import type {
  CloudAuthenticate,
  CloudPrincipal,
} from "../../cloud-contract.ts";
import type { AccountMediaOptions } from "../media.ts";
import { ownerKey } from "../directory.ts";
import path from "node:path";
import {
  SharedTaskStore,
  SharedTaskError,
  type SharedTaskOptions,
} from "./store.ts";
import { SharedTaskMedia } from "./media.ts";
import { sharedTaskPage } from "./page.ts";

export const SHARED_TASK_PATH = "/api/device-link/shared-tasks";
export type SharedTaskConfiguration = Omit<
  SharedTaskOptions,
  "hostOnline" | "isSessionActive"
>;
export class SharedTaskService {
  readonly store: SharedTaskStore;
  readonly media: SharedTaskMedia;
  readonly page: ReturnType<typeof sharedTaskPage>;
  private lastScan = 0;
  private readonly rates = new Map<string, { until: number; count: number }>();
  constructor(
    directory: string,
    options: SharedTaskOptions,
    media: AccountMediaOptions,
    authenticate: CloudAuthenticate,
  ) {
    for (const callback of [
      options.assertLocked,
      options.isSessionActive,
      options.readSubject,
      options.readAccountStatus,
      options.hostOnline,
    ])
      if (typeof callback !== "function") throw Error("共享任务账户适配缺失");
    this.page = sharedTaskPage(media.publicBaseUrl);
    this.store = new SharedTaskStore(directory, options);
    this.media = new SharedTaskMedia(
      path.join(directory, "media"),
      media,
      this.store,
      authenticate,
    );
  }
  execute(
    method: string,
    pathname: string,
    body: unknown,
    actor: CloudPrincipal,
  ) {
    const now = performance.now();
    for (const [key, rate] of this.rates)
      if (rate.until <= now) this.rates.delete(key);
    const key = ownerKey(actor),
      rate = this.rates.get(key);
    if ((!rate && this.rates.size >= 1024) || (rate?.count ?? 0) >= 120)
      throw new SharedTaskError("RATE_LIMITED");
    this.rates.set(key, {
      until: rate?.until ?? now + 60_000,
      count: (rate?.count ?? 0) + 1,
    });
    try {
      return this.store.execute(
        method,
        pathname.slice(SHARED_TASK_PATH.length),
        body,
        actor,
      );
    } catch (error) {
      if (error instanceof Error && error.message === "INVALID_PARAMS")
        throw new SharedTaskError("INVALID_PARAMS");
      throw error;
    } finally {
      this.media.maintain();
    }
  }
  presenceChanged() {
    this.store.maintain();
  }
  maintain() {
    try {
      const now = performance.now();
      if (now - this.lastScan >= 30_000) {
        this.lastScan = now;
        this.store.maintain();
      }
    } finally {
      this.media.maintain();
    }
  }
  async close() {
    this.store.close();
    this.rates.clear();
    await this.media.close();
  }
}
