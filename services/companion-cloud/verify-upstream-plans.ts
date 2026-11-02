/**
 * 复现 v121 原计划事务与提示词测试；只生成 .codex-audit 合成验收文件。
 * 测试源码与被测函数逐字取自固定 Git tree，数据库适配仅限内存测试。
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { pinnedClient } from "./pinnedClient.ts";

const source = process.env.OLUME_CLIENT_SOURCE;
if (!source || !path.isAbsolute(source)) {
  throw Error("请通过 OLUME_CLIENT_SOURCE 指定上游 Git 仓库的绝对路径");
}
const baseline = "727afb1ad6902176e2ec55254154b900c489a998";
const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const audit = path.join(root, ".codex-audit");
const raw = execFileSync(
  "git",
  [
    "show",
    `${baseline}:apps/desktop/src/main/maker-ipc/__tests__/botGroupChatService.test.ts`,
  ],
  { cwd: source, encoding: "utf8" },
);
function slice(from: string, to: string) {
  const start = raw.indexOf(from);
  const end = raw.indexOf(to, start + from.length);
  if (start < 0 || end < start) throw Error("固定上游测试源码边界不匹配");
  return raw.slice(start, end);
}
const tests = slice(
  "describe('分工 plan transactions'",
  "/** Stands in for the attachment store",
);
const database = slice("function createDatabase()", "\ntype Script =");
const transactionPath = path.join(
  source,
  "apps/desktop/src/main/localDb/worker/opHandlers/botGroupsTx.ts",
);
const divisionPath = path.join(
  source,
  "apps/desktop/src/main/maker-ipc/botGroupDivision.ts",
);
const result = await build({
  stdin: {
    loader: "ts",
    resolveDir: source,
    contents: `
      import { describe,it,expect,beforeEach,afterEach } from 'vitest';
      import { DatabaseSync } from 'node:sqlite';
      import { buildPlanDecisionPrompt,buildPlanStepBrief,parsePlanDecision } from ${JSON.stringify(divisionPath)};
      // 原测试依赖 better-sqlite3；这里以 Node 22 内存 SQLite 适配它使用的两项接口。
      class Database extends DatabaseSync {
        pragma(value) { this.exec('PRAGMA '+value); }
        transaction(action) { return () => {
          this.exec('BEGIN');
          try { const result=action(); this.exec('COMMIT'); return result; }
          catch(error) { this.exec('ROLLBACK'); throw error; }
        }; }
      }
      const h={sqlite:null};
      ${database}
      ${tests}
    `,
  },
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["vitest"],
  write: false,
  plugins: [
    {
      name: "test-db-dispatch",
      setup(builder) {
        // 仅缩窄原事务分发器的加载面；两个被测事务处理函数仍使用原源码。
        builder.onResolve(
          { filter: /localDb\/worker\/opHandlers\/tx\.js$/ },
          () => ({ path: "test-db-dispatch", namespace: "db-adapter" }),
        );
        builder.onLoad({ filter: /.*/, namespace: "db-adapter" }, () => ({
          loader: "ts",
          resolveDir: source,
          contents: `import {botGroupsSettleStep,botGroupsCreatePlan} from ${JSON.stringify(transactionPath)};
            export function tx(db,request) {
              return ({'botGroups.settleStep':botGroupsSettleStep,'botGroups.createPlan':botGroupsCreatePlan})[request.name](db,request.args);
            }`,
        }));
      },
    },
    pinnedClient(source, baseline),
  ],
});
await mkdir(audit, { recursive: true });
await writeFile(
  path.join(audit, "plan-original.test.mjs"),
  result.outputFiles![0]!.text,
);
await writeFile(
  path.join(audit, "plan-upstream.config.mjs"),
  `export default {root:${JSON.stringify(root)},cacheDir:'./.codex-audit/plan-test-cache',test:{environment:'node',include:['.codex-audit/plan-original.test.mjs']}};\n`,
);
console.log(
  "上游原测试已生成；执行 pnpm exec vitest run --config .codex-audit/plan-upstream.config.mjs --maxWorkers=2",
);
