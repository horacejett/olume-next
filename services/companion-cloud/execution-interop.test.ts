import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";
import { expect, test, vi } from "vitest";
import { pinnedClient } from "./pinnedClient.ts";
import { harness, setup, cleanups } from "./testHarness.ts";
import type { Execution } from "./state.ts";

const source = process.env.OLUME_CLIENT_SOURCE;
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
type Request = <T>(
  route: string,
  method?: string,
  body?: unknown,
  actor?: string,
) => Promise<T>;
interface Run {
  execution: Execution;
  sessionId: string;
  clientId: string;
  started: number;
}
interface Consumer {
  ChatResponseError: new (code: string, status: number) => Error;
  create(
    api: Request,
    abortLane: () => Promise<void>,
  ): {
    claim(actor: string): Promise<Execution>;
    track(run: Run): void;
    has(id: string): boolean;
    cancelExecution(run: Run): Promise<void>;
    checkLease(run: Run): Promise<void>;
  };
}

test.skipIf(!source)(
  "Given v121 原取消与心跳函数 When 本机停止、远端停止或取消回执丢失 Then 原执行器确认取消且只中止一次",
  async () => {
    const raw = execFileSync(
      "git",
      ["show", `${baseline}:apps/desktop/src/main/maker-ipc/chatServer.ts`],
      { cwd: source, encoding: "utf8" },
    );
    const between = (from: string, to: string) => {
      const start = raw.indexOf(from),
        end = raw.indexOf(to, start + from.length);
      expect(start).toBeGreaterThan(0);
      expect(end).toBeGreaterThan(start);
      return raw.slice(start, end);
    };
    await mkdir(".codex-audit", { recursive: true });
    const directory = await mkdtemp(
      path.join(process.cwd(), ".codex-audit/execution-consumer-"),
    );
    cleanups.push(() => rm(directory, { recursive: true, force: true }));
    const output = await build({
      stdin: {
        loader: "ts",
        resolveDir: source,
        contents: `
    import { randomUUID } from 'node:crypto';
    import { chatErrorDiagnostic } from ${JSON.stringify(path.join(source!, "apps/desktop/src/main/maker-ipc/chatServerErrors.ts"))};
    ${between("export class ChatResponseError", "const ATTACHMENT_REFRESH_COALESCE_MS")}
    ${between("const CHAT_REFRESHABLE_ERROR_CODES", "/** A file this computer")}
    const TURN_TIMEOUT_MS=2*60*60*1000;
    export function create(api,abortLane) {
      const executorId='original-executor',current=()=>true,changed=()=>{};
      const running=new Map(),checking=new Set(),recheck=new Set();
      const deps={abortLane},forgetRun=run=>running.delete(run.execution.id);
      const directRoomClaims=true;let memberJoinedClaims=false;
      ${between("  async function updateExecution(", "  async function validateExecutionAuthority(")}
      ${between("  async function cancelExecution(", "  /** Reads one message by ID")}
      ${between("  async function claim(actorId:", "  /**\n   * A busy companion")}
      ${between("  async function checkLease(", "  const heartbeat = setInterval")}
      return {claim,track:run=>running.set(run.execution.id,run),has:id=>running.has(id),cancelExecution,checkLease};
    }
  `,
      },
      bundle: true,
      platform: "node",
      format: "esm",
      write: false,
      plugins: [pinnedClient(source!, baseline)],
    });
    const file = path.join(directory, "consumer.mjs");
    await writeFile(file, output.outputFiles![0]!.text);
    const original = (await import(file)) as Consumer;
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const origin of ["local", "remote", "lost-response"]) {
        const h = await harness();
        const { bot } = await setup(h);
        const room = (
          await h.call("/conversations", "POST", {
            operationId: randomUUID(),
            kind: "group",
            name: "原停止入口",
            participants: [bot],
          })
        ).data.id;
        await h.call(`/conversations/${room}/messages`, "POST", {
          operationId: randomUUID(),
          content: [{ type: "text", text: "合成任务" }],
        });
        let lost = false;
        const writes: Array<{ route: string; body: unknown }> = [];
        const api: Request = async <T>(
          route: string,
          method = "GET",
          body?: unknown,
          actor?: string,
        ) => {
          if (method !== "GET") writes.push({ route, body });
          const response = await h.call(route, method, body, actor);
          if (response.status >= 400)
            throw new original.ChatResponseError(
              response.data.error.code,
              response.status,
            );
          // 服务已完成取消，模拟响应在返回客户端前丢失。
          if (
            origin === "lost-response" &&
            !lost &&
            (body as { action?: string })?.action === "cancel"
          ) {
            lost = true;
            throw Error("合成传输中断");
          }
          return response.data as T;
        };
        const abort = vi.fn(async () => {});
        const consumer = original.create(api, abort);
        const execution = await consumer.claim(bot);
        const run = {
          execution,
          sessionId: "synthetic-lane",
          clientId: "synthetic-input",
          started: Date.now(),
        };
        consumer.track(run);
        await h.call(
          `/conversations/${room}/executions/${execution.id}/control`,
          "POST",
          { operationId: "stop", action: "stop" },
          undefined,
          "one:b",
        );
        if (origin === "remote") await consumer.checkLease(run);
        else await consumer.cancelExecution(run);
        if (origin === "lost-response") {
          expect(consumer.has(execution.id)).toBe(true);
          vi.setSystemTime(Date.now() + 16000);
          await consumer.checkLease(run);
        }
        expect(consumer.has(execution.id)).toBe(false);
        expect(abort).toHaveBeenCalledTimes(1);
        const terminal = writes.filter(
          (value) => (value.body as { action?: string })?.action === "cancel",
        );
        expect(terminal).toHaveLength(origin === "lost-response" ? 2 : 1);
        if (terminal.length === 2) expect(terminal[1]).toEqual(terminal[0]);
        expect(
          writes.some(
            (value) =>
              (value.body as { action?: string })?.action === "complete",
          ),
        ).toBe(false);
        expect(
          (await h.call(`/conversations/${room}/executions`)).data,
        ).toEqual([expect.objectContaining({ status: "cancelled" })]);
        expect(
          (await h.call(`/conversations/${room}/messages`)).data,
        ).toHaveLength(1);
        await h.close();
      }
    } finally {
      vi.useRealTimers();
    }
  },
);
