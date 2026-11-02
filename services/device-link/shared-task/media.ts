/** 专用task/uploader桶复用原账户媒体适配；能力票据始终绑定真实登录及成员代次。 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
  CloudAuthenticate,
  CloudPrincipal,
} from "../../cloud-contract.ts";
import { RelayError } from "../../../packages/device-link-relay/src/errors.ts";
import { AccountMedia, type AccountMediaOptions } from "../media.ts";
import { SharedTaskStore } from "./store.ts";
import { id } from "./persistence.ts";

export const SHARED_MEDIA_PREFIX = "cindy/device-link/shared-task/";
export const SHARED_MEDIA_QUERY = "sharedTaskMedia";
interface MediaContext {
  token: string;
  taskId: string;
  uploader: string;
  generation: string;
  writer: boolean;
  actor: CloudPrincipal;
}
export class SharedTaskMedia {
  private readonly media: AccountMedia;
  constructor(
    directory: string,
    options: AccountMediaOptions,
    private readonly store: SharedTaskStore,
    authenticate: CloudAuthenticate,
  ) {
    const guardedOptions = {
      ...options,
      isCurrent: (serialized: string) => {
        try {
          const context: MediaContext = JSON.parse(serialized);
          return this.current(context);
        } catch {
          return false;
        }
      },
    };
    this.media = new AccountMedia(
      directory,
      guardedOptions,
      async (serialized) => {
        // 仅由本适配器序列化并保存在进程内ticket；从不接受HTTP传入此上下文。
        const context: MediaContext = JSON.parse(serialized);
        const actor = await authenticate(context.token);
        if (!this.current({ ...context, actor }))
          throw new RelayError("FORBIDDEN", "shared task access changed");
        return this.identity(actor, context);
      },
    );
  }
  private current(context: MediaContext): boolean {
    const authority = this.store.media(context.actor, context.taskId);
    return (
      authority.generation === context.generation &&
      (!context.writer ||
        authority.callerAccountId === context.uploader ||
        authority.ownerAccountId === authority.callerAccountId)
    );
  }
  private identity(
    actor: CloudPrincipal,
    context: MediaContext,
  ): CloudPrincipal {
    return {
      ...actor,
      ownerId: JSON.stringify([context.taskId, context.uploader]),
    };
  }
  private context(
    token: string,
    actor: CloudPrincipal,
    taskId: string,
    uploader?: string,
    writer = false,
  ): MediaContext {
    const authority = this.store.media(actor, taskId);
    const selected = uploader ?? authority.callerAccountId;
    if (
      writer &&
      selected !== authority.callerAccountId &&
      authority.ownerAccountId !== authority.callerAccountId
    )
      throw new RelayError("FORBIDDEN", "shared task object is read only");
    return {
      token,
      taskId,
      uploader: selected,
      generation: authority.generation,
      writer,
      actor: { ...actor },
    };
  }
  private key(value: unknown) {
    if (typeof value !== "string" || !value.startsWith(SHARED_MEDIA_PREFIX))
      throw new RelayError("BAD_REQUEST", "invalid shared task key");
    const [taskId, uploader, key, extra] = value
      .slice(SHARED_MEDIA_PREFIX.length)
      .split("/");
    if (
      extra !== undefined ||
      !key ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{1,16}$/.test(
        key,
      )
    )
      throw new RelayError("BAD_REQUEST", "invalid shared task key");
    return { taskId: id(taskId), uploader: id(uploader), key };
  }
  private url(value: string): string {
    const url = new URL(value);
    url.searchParams.set(SHARED_MEDIA_QUERY, "1");
    return url.href;
  }
  async presignPut(
    token: string,
    actor: CloudPrincipal,
    input: Record<string, unknown>,
  ) {
    if (
      Object.keys(input).some(
        (key) => !["sharedTaskId", "size", "ext", "contentType"].includes(key),
      )
    )
      throw new RelayError("BAD_REQUEST", "invalid shared task upload");
    const context = this.context(token, actor, id(input.sharedTaskId));
    const result = await this.media.presignPut(
      JSON.stringify(context),
      this.identity(actor, context),
      { size: input.size, ext: input.ext, contentType: input.contentType },
    );
    return {
      ...result,
      key:
        SHARED_MEDIA_PREFIX +
        [context.taskId, context.uploader, result.key].join("/"),
      putUrl: this.url(result.putUrl),
    };
  }
  async presignGet(token: string, actor: CloudPrincipal, value: unknown) {
    const { taskId, uploader, key } = this.key(value),
      context = this.context(token, actor, taskId, uploader);
    const result = await this.media.presignGet(
      JSON.stringify(context),
      this.identity(actor, context),
      key,
    );
    return { ...result, getUrl: this.url(result.getUrl) };
  }
  async delete(token: string, actor: CloudPrincipal, value: unknown) {
    const { taskId, uploader, key } = this.key(value),
      context = this.context(token, actor, taskId, uploader, true);
    await this.media.delete(
      JSON.stringify(context),
      this.identity(actor, context),
      key,
    );
  }
  handleBlob(request: IncomingMessage, response: ServerResponse) {
    return this.media.handleBlob(request, response);
  }
  maintain() {
    this.media.maintain();
  }
  close() {
    return this.media.close();
  }
}
