/** 按v121公开消费者合同适配；账户/session来自宿主，task内容仍由原Desktop执行。 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { CloudPrincipal } from "../../cloud-contract.ts";
import type {
  Envelope,
  SharedTaskScope,
} from "../../../packages/device-link-protocol/src/index.ts";
import { parseTransportAck } from "../../../packages/device-link/src/transport.ts";
import { parseSharedTaskSnapshot, SHARED_TASK_MAX_GUESTS } from "../../../packages/device-link/src/sharedTask.ts";
import {
  readProviderAccountStatus,
  type ReadProviderAccountStatus,
} from "../provider-account-status.ts";
import { record } from "../protocol.ts";
import {
  taskPersistence,
  id,
  label,
  sessionSourceFields,
  type Task,
  type Guest,
  type TaskState,
} from "./persistence.ts";
export type SessionIdentity = Pick<
  CloudPrincipal,
  "ownerId" | "region" | "deviceId" | "sessionId"
>;
export interface SharedTaskOptions {
  assertLocked(): void;
  readAccountStatus: ReadProviderAccountStatus;
  isSessionActive(identity: SessionIdentity): boolean;
  /** 上游公开accountId为membership.id；路由仍只使用内部ownerId。 */
  readSubject(identity: CloudPrincipal): string;
  hostOnline(
    identity: Pick<CloudPrincipal, "ownerId" | "region" | "deviceId">,
  ): boolean;
  now?: () => number;
}
const status = {
  INVALID_PARAMS: 400,
  NOT_FOUND: 404,
  PERMISSION_DENIED: 403,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  SHARED_TASK_HOST_LIMIT: 409,
  SHARED_TASK_JOIN_LIMIT: 409,
  SHARED_TASK_GUEST_LIMIT: 409,
  SHARED_TASK_SELF_JOIN: 409,
  SERVICE_UNAVAILABLE: 503,
} as const;
export class SharedTaskError extends Error {
  constructor(readonly code: keyof typeof status) {
    super(code);
  }
  get status() {
    return status[this.code];
  }
}
export interface SharedTaskRoute {
  destination: {
    ownerId: string;
    region: CloudPrincipal["region"];
    deviceId: string;
  };
  scope: SharedTaskScope;
  generation: string;
}
export interface MediaAuthority {
  callerAccountId: string;
  ownerAccountId: string;
  generation: string;
}
export const invitationDigest = (token: string) =>
  createHash("sha256").update(token).digest("hex");
function fields(value: unknown, allowed: string[]): Record<string, unknown> {
  if (
    !record(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    throw new SharedTaskError("INVALID_PARAMS");
  return value;
}
export class SharedTaskStore {
  private state: TaskState;
  private readonly persistence;
  private readonly now: () => number;
  private stopped = false;
  private lastTime: number;
  constructor(
    directory: string,
    private readonly options: SharedTaskOptions,
  ) {
    this.persistence = taskPersistence(directory, options.assertLocked);
    this.state = this.persistence.load();
    this.now = options.now ?? Date.now;
    this.lastTime = this.now();
  }
  ready(): boolean {
    try {
      this.available();
      return true;
    } catch {
      return false;
    }
  }
  private available(): number {
    if (this.stopped) throw new SharedTaskError("SERVICE_UNAVAILABLE");
    this.options.assertLocked();
    const now = this.now();
    if (!Number.isSafeInteger(now) || now < this.lastTime) {
      this.stopped = true;
      throw new SharedTaskError("SERVICE_UNAVAILABLE");
    }
    this.lastTime = now;
    return now;
  }
  private account(who: Pick<CloudPrincipal, "ownerId" | "region">) {
    return readProviderAccountStatus(this.options.readAccountStatus, who);
  }
  private session(who: SessionIdentity): boolean | undefined {
    try {
      const result: unknown = this.options.isSessionActive(who);
      if (result instanceof Promise) void result.catch(() => undefined);
      return typeof result === "boolean" ? result : undefined;
    } catch {
      return undefined;
    }
  }
  private actor(who: CloudPrincipal): string {
    const account = this.account(who),
      session = this.session(who);
    if (!account || session === undefined)
      throw new SharedTaskError("SERVICE_UNAVAILABLE");
    if (!account.active || !session || who.expiresAt <= this.lastTime)
      throw new SharedTaskError("PERMISSION_DENIED");
    return account.generation;
  }
  private owner(task: Task): SessionIdentity {
    return {
      ownerId: task.ownerId,
      region: task.region,
      deviceId: task.hostDeviceId,
      sessionId: task.hostSessionId,
    };
  }
  private closeTask(task: Task) {
    if (task.status === "closed") return;
    task.status = "closed";
    task.inviteDigest = null;
    task.revision++;
  }
  private remove(task: Task, guest: Guest) {
    if (!guest.active) return;
    guest.active = false;
    guest.deviceIds = [];
    guest.version++;
    guest.removedInvite = task.inviteGeneration;
    task.revision++;
  }
  private reconcile(state: TaskState) {
    for (const task of state.tasks) {
      if (task.status === "closed") continue;
      const owner = this.owner(task),
        account = this.account(owner);
      if (
        (account &&
          (!account.active || account.generation !== task.ownerGeneration)) ||
        this.session(owner) === false
      ) {
        this.closeTask(task);
        continue;
      }
      if (
        task.offlineSince !== null &&
        this.lastTime - task.offlineSince >= 60_000
      ) {
        this.closeTask(task);
        continue;
      }
      const online = this.options.hostOnline(owner);
      if (online) task.offlineSince = null;
      else if (task.offlineSince === null) task.offlineSince = this.lastTime;
      for (const guest of task.guests) {
        const account = this.account({
          ownerId: guest.ownerId,
          region: task.region,
        });
        if (
          guest.active &&
          account &&
          (!account.active || account.generation !== guest.generation)
        )
          this.remove(task, guest);
      }
    }
  }
  private transaction<T>(work: (state: TaskState) => T): T {
    this.available();
    const reconciled = structuredClone(this.state);
    this.reconcile(reconciled);
    this.commit(reconciled);
    const next = structuredClone(this.state),
      result = work(next);
    this.commit(next);
    return structuredClone(result);
  }
  private commit(next: TaskState) {
    if (JSON.stringify(next) === JSON.stringify(this.state)) return;
    try {
      this.persistence.save(next);
      this.state = next;
    } catch {
      this.stopped = true;
      throw new SharedTaskError("SERVICE_UNAVAILABLE");
    }
  }
  maintain(): void {
    this.transaction(() => undefined);
  }
  private live(task: Task): boolean {
    if (task.status !== "active") return false;
    const owner = this.owner(task),
      account = this.account(owner),
      session = this.session(owner);
    // 暂时不能读取权威事实不等于成员已离开；不能给客户端一个成功的空目录。
    if (!account || session === undefined)
      throw new SharedTaskError("SERVICE_UNAVAILABLE");
    return (
      account.active && account.generation === task.ownerGeneration && session
    );
  }
  private guest(task: Task, actor: CloudPrincipal): Guest | undefined {
    const account = this.account(actor);
    return task.guests.find(
      (guest) =>
        guest.active &&
        guest.ownerId === actor.ownerId &&
        account?.active &&
        guest.generation === account.generation,
    );
  }
  private find(
    state: TaskState,
    taskId: string,
    actor: CloudPrincipal,
    owner = false,
  ): Task {
    const task = state.tasks.find(
      (row) => row.sharedTaskId === taskId && row.region === actor.region,
    );
    if (
      !task ||
      (task.ownerId !== actor.ownerId &&
        (owner || !this.guest(task, actor) || !this.live(task)))
    )
      throw new SharedTaskError("NOT_FOUND");
    return task;
  }
  private addDevice(task: Task, guest: Guest, deviceId: string) {
    if (guest.deviceIds.includes(deviceId)) return;
    if (guest.deviceIds.length >= 64) throw new SharedTaskError("RATE_LIMITED");
    guest.deviceIds.push(deviceId);
    guest.version++;
    task.revision++;
  }
  private detail(task: Task) {
    const guests = task.guests.filter((guest) => guest.active);
    return {
      ...parseSharedTaskSnapshot({ ...task, guests }),
      title: task.title,
      ...sessionSourceFields(task.sessionSource),
      guests: guests.map(
        ({
          memberId,
          accountId,
          version,
          deviceIds,
          displayName,
          joinedAt,
        }) => ({
          memberId,
          accountId,
          version,
          deviceIds: [...deviceIds],
          displayName,
          joinedAt,
        }),
      ),
    };
  }
  private create(
    state: TaskState,
    body: unknown,
    actor: CloudPrincipal,
    generation: string,
  ) {
    const input = fields(body, ["sessionId", "title", "sessionSource"]),
      sessionId = id(input.sessionId),
      title = label(input.title),
      source = sessionSourceFields(input.sessionSource);
    const existing = state.tasks.find(
      (task) =>
        task.region === actor.region &&
        task.ownerId === actor.ownerId &&
        task.hostDeviceId === actor.deviceId &&
        task.sessionId === sessionId &&
        this.live(task),
    );
    if (existing)
      return {
        sharedTaskId: existing.sharedTaskId,
        revision: existing.revision,
      };
    if (
      state.tasks.filter(
        (task) =>
          task.region === actor.region &&
          task.ownerId === actor.ownerId &&
          this.live(task),
      ).length >= 5
    )
      throw new SharedTaskError("SHARED_TASK_HOST_LIMIT");
    if (state.tasks.length >= 10_000) throw new SharedTaskError("RATE_LIMITED");
    const task: Task = {
      sharedTaskId: randomUUID(),
      sessionId,
      title,
      ...source,
      ownerId: actor.ownerId,
      ownerAccountId: id(this.options.readSubject(actor)),
      hostDeviceId: actor.deviceId,
      hostSessionId: actor.sessionId,
      ownerGeneration: generation,
      region: actor.region,
      revision: 1,
      status: "active",
      guests: [],
      inviteDigest: null,
      inviteGeneration: 0,
      offlineSince: this.options.hostOnline(actor) ? null : this.lastTime,
    };
    state.tasks.push(task);
    return { sharedTaskId: task.sharedTaskId, revision: task.revision };
  }
  private join(
    state: TaskState,
    body: unknown,
    actor: CloudPrincipal,
    generation: string,
  ) {
    const input = fields(body, ["invitation", "displayName"]);
    if (
      typeof input.invitation !== "string" ||
      !/^[A-Za-z0-9_-]{43}$/.test(input.invitation)
    )
      throw new SharedTaskError("INVALID_PARAMS");
    const task = state.tasks.find(
      (task) =>
        task.region === actor.region &&
        task.inviteDigest === invitationDigest(input.invitation as string) &&
        this.live(task),
    );
    if (!task) throw new SharedTaskError("NOT_FOUND");
    if (task.ownerId === actor.ownerId)
      throw new SharedTaskError("SHARED_TASK_SELF_JOIN");
    const displayName = label(input.displayName);
    const guest = task.guests.find((guest) => guest.ownerId === actor.ownerId);
    if (guest?.active) {
      this.addDevice(task, guest, actor.deviceId);
      return {
        sharedTaskId: task.sharedTaskId,
        memberId: guest.memberId,
        status: "joined",
        created: false,
      };
    }
    if (guest && guest.removedInvite >= task.inviteGeneration)
      throw new SharedTaskError("NOT_FOUND");
    if (task.guests.filter((guest) => guest.active).length >= SHARED_TASK_MAX_GUESTS)
      throw new SharedTaskError("SHARED_TASK_GUEST_LIMIT");
    if (
      state.tasks.filter(
        (task) =>
          task.region === actor.region &&
          this.live(task) &&
          this.guest(task, actor),
      ).length >= 5
    )
      throw new SharedTaskError("SHARED_TASK_JOIN_LIMIT");
    if (!guest && task.guests.length >= 1024)
      throw new SharedTaskError("RATE_LIMITED");
    const added: Guest = {
      memberId: randomUUID(),
      ownerId: actor.ownerId,
      accountId: id(this.options.readSubject(actor)),
      generation,
      version: (guest?.version ?? 0) + 1,
      deviceIds: [actor.deviceId],
      displayName,
      joinedAt: this.lastTime,
      active: true,
      removedInvite: guest?.removedInvite ?? 0,
    };
    if (guest) task.guests[task.guests.indexOf(guest)] = added;
    else task.guests.push(added);
    task.revision++;
    return {
      sharedTaskId: task.sharedTaskId,
      memberId: added.memberId,
      status: "joined",
      created: true,
    };
  }
  execute(
    method: string,
    route: string,
    body: unknown,
    actor: CloudPrincipal,
  ): unknown {
    return this.transaction((state) => {
      const generation = this.actor(actor);
      if (route === "" && method === "GET") {
        return {
          sharedTasks: state.tasks
            .filter(
              (task) =>
                task.region === actor.region &&
                (task.ownerId === actor.ownerId || this.guest(task, actor)) &&
                this.live(task),
            )
            .map(
              ({
                sharedTaskId,
                sessionId,
                ownerAccountId,
                hostDeviceId,
                title,
                sessionSource,
                revision,
              }) => ({
                sharedTaskId,
                sessionId,
                ownerAccountId,
                hostDeviceId,
                title,
                ...sessionSourceFields(sessionSource),
                revision,
              }),
            ),
        };
      }
      if (route === "" && method === "POST")
        return this.create(state, body, actor, generation);
      if (route === "/join" && method === "POST")
        return this.join(state, body, actor, generation);
      const parts = route.split("/").slice(1),
        taskId = id(parts[0]);
      const task = this.find(state, taskId, actor);
      if (parts.length === 1 && method === "GET") {
        if (task.status === "active" && !this.live(task))
          throw new SharedTaskError("NOT_FOUND");
        const guest = this.guest(task, actor);
        if (guest) this.addDevice(task, guest, actor.deviceId);
        return this.detail(task);
      }
      if (method !== "POST") throw new SharedTaskError("NOT_FOUND");
      fields(body, []);
      if (parts.length === 2 && parts[1] === "leave") {
        const guest = task.guests.find(
          (guest) => guest.ownerId === actor.ownerId,
        );
        if (!guest) throw new SharedTaskError("PERMISSION_DENIED");
        this.remove(task, guest);
        return { memberId: guest.memberId, status: "left" };
      }
      if (task.ownerId !== actor.ownerId)
        throw new SharedTaskError("PERMISSION_DENIED");
      if (parts.length === 2 && parts[1] === "close") {
        this.closeTask(task);
        return { sharedTaskId: taskId, status: "closed" };
      }
      if (!this.live(task)) throw new SharedTaskError("NOT_FOUND");
      if (parts.length === 2 && parts[1] === "invites") {
        const invitation = randomBytes(32).toString("base64url");
        task.inviteDigest = invitationDigest(invitation);
        task.inviteGeneration++;
        task.revision++;
        return { sharedTaskId: taskId, invitation };
      }
      if (
        parts.length === 4 &&
        parts[1] === "members" &&
        parts[3] === "remove"
      ) {
        const memberId = id(parts[2]),
          guest = task.guests.find((guest) => guest.memberId === memberId);
        if (!guest) throw new SharedTaskError("NOT_FOUND");
        this.remove(task, guest);
        return { memberId, status: "removed" };
      }
      throw new SharedTaskError("NOT_FOUND");
    });
  }
  media(actor: CloudPrincipal, taskId: string): MediaAuthority {
    return this.transaction((state) => {
      const accountGeneration = this.actor(actor),
        task = this.find(state, taskId, actor);
      if (!this.live(task)) throw new SharedTaskError("NOT_FOUND");
      const guest = this.guest(task, actor);
      if (
        task.ownerId !== actor.ownerId &&
        !guest?.deviceIds.includes(actor.deviceId)
      )
        throw new SharedTaskError("PERMISSION_DENIED");
      return {
        callerAccountId: id(this.options.readSubject(actor)),
        ownerAccountId: task.ownerAccountId,
        generation: [
          task.sharedTaskId,
          task.ownerGeneration,
          accountGeneration,
          guest?.memberId ?? "host",
          guest?.version ?? 0,
        ].join(":"),
      };
    });
  }
  route(actor: CloudPrincipal, frame: Envelope): SharedTaskRoute | null {
    try {
      return this.transaction((state) => {
        this.actor(actor);
        const scope = frame.sharedTask;
        if (!scope || frame.providerShare) return null;
        const task = this.find(state, scope.sharedTaskId, actor);
        if (!this.live(task)) return null;
        const host =
          task.ownerId === actor.ownerId &&
          task.hostDeviceId === actor.deviceId;
        const guest = this.guest(task, actor);
        let destination: SharedTaskRoute["destination"],
          source: SharedTaskScope["target"],
          generation: string;
        if (host && scope.target.role === "guest") {
          const memberId = scope.target.memberId;
          const target = task.guests.find(
            (guest) => guest.active && guest.memberId === memberId,
          );
          if (
            !target ||
            !target.deviceIds.includes(frame.dst ?? "") ||
            !this.account({ ownerId: target.ownerId, region: task.region })
              ?.active
          )
            return null;
          if (
            !["link-accept", "link-close", "invoke-result", "push"].includes(
              frame.kind,
            )
          )
            return null;
          destination = {
            ownerId: target.ownerId,
            region: task.region,
            deviceId: frame.dst!,
          };
          source = { role: "host" };
          generation = target.version.toString();
        } else if (
          guest &&
          guest.deviceIds.includes(actor.deviceId) &&
          scope.target.role === "host" &&
          frame.dst === task.hostDeviceId
        ) {
          if (
            !["link-open", "link-close", "invoke", "push"].includes(
              frame.kind,
            ) ||
            (frame.kind === "push" && !parseTransportAck(frame))
          )
            return null;
          destination = {
            ownerId: task.ownerId,
            region: task.region,
            deviceId: task.hostDeviceId,
          };
          source = { role: "guest", memberId: guest.memberId };
          generation = guest.version.toString();
        } else return null;
        return {
          destination,
          scope: {
            sharedTaskId: task.sharedTaskId,
            target: scope.target,
            source,
          },
          generation: task.revision + ":" + generation,
        };
      });
    } catch {
      return null;
    }
  }
  removeDevice(
    owner: Pick<CloudPrincipal, "ownerId" | "region">,
    deviceId: string,
  ) {
    this.transaction((state) => {
      for (const task of state.tasks) {
        if (task.region !== owner.region) continue;
        if (task.ownerId === owner.ownerId && task.hostDeviceId === deviceId)
          this.closeTask(task);
        const guest = task.guests.find(
          (guest) => guest.active && guest.ownerId === owner.ownerId,
        );
        if (guest?.deviceIds.includes(deviceId)) {
          guest.deviceIds = guest.deviceIds.filter((id) => id !== deviceId);
          guest.version++;
          task.revision++;
        }
      }
    });
  }
  close() {
    this.stopped = true;
  }
}
