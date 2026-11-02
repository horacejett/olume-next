// 合成文件集成：覆盖原单路径用例未组合验证的 namespace 身份与 descriptor 信任。
// 实际入口为 scanAllSkills → Pi 扫描 → 列表投影 → Main grant，以及正式内置技能读取器。
// 仅替换 Electron、账户外部环境和 registry；所有文件均来自独立临时目录。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { AgentSkillCommand, Maker } from "@cindy/maker-core";
import { scanPiCustomizations } from "@cindy/maker-core/customization-scanner";

const state = vi.hoisted(() => ({ root: "" }));
vi.mock("electron", () => ({
  app: { getPath: (name: string) => path.join(state.root, name) },
}));
vi.mock("../../logger", () => ({
  createLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
}));
vi.mock("../registry", () => ({
  registryService: {
    listAllInstalls: async () => [],
    getInstall: async () => null,
  },
}));
vi.mock("../customizationScanHost", async () => {
  const { buildSkillList } = await import("../skillListProjection");
  return { projectSkillList: buildSkillList };
});

import { scanAllSkills, isExistingSkillPathGranted } from "../scanner";
import { prepareSkillScanGrants } from "../skillScanGrants";
import { isLocalSkillTargetCurrent } from "../localSkillTarget";
import {
  activeCindyBuiltInAgentSkills,
  builtInSkillDescriptors,
  prepareBuiltInSkills,
} from "../../maker-host/built-in-skills";
import {
  readDisabledSkillPaths,
  setCindySkillEnabled,
  skillActivationKey,
} from "../activationPreferences";

beforeAll(() => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), "olume-namespace-audit-"));
});
afterAll(() => fs.rmSync(state.root, { recursive: true, force: true }));

function skill(folder: string, name = path.basename(folder)): string {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, "SKILL.md"),
    `---\nname: ${name}\n---\n${folder}\n`,
  );
  return folder;
}

async function scan(home: string) {
  const mockedHome = vi.spyOn(os, "homedir").mockReturnValue(home);
  try {
    return await scanAllSkills({}, {
      listCustomizations: scanPiCustomizations,
    } as unknown as Maker);
  } finally {
    mockedHome.mockRestore();
  }
}

it("独立审查：同名 namespace 与直接技能保留三份物理身份，不把 namespace 授权为技能", async () => {
  const home = path.join(state.root, "collision");
  const discovery = path.join(home, ".agents", "skills");
  const direct = skill(path.join(discovery, "echo"));
  const first = skill(path.join(discovery, "@alpha", "echo"));
  const second = skill(path.join(discovery, "@beta", "echo"));
  const outside = skill(path.join(state.root, "outside-namespace", "hidden"));
  fs.symlinkSync(
    path.dirname(outside),
    path.join(discovery, "@linked"),
    process.platform === "win32" ? "junction" : "dir",
  );

  const result = await scan(home);
  expect(result.skills).toHaveLength(3);
  expect(new Set(result.skills.map((entry) => entry.id)).size).toBe(3);
  expect(new Set(result.skills.map((entry) => entry.sourceKey)).size).toBe(3);
  expect(
    result.skills.every(
      (entry) => entry.requiresSourceKey && entry.canUninstall,
    ),
  ).toBe(true);
  const grants = prepareSkillScanGrants({
    skills: result.skills,
    managedSkillRoots: [],
    builtInSkills: [],
  });
  const physical = [direct, first, second].map((entry) =>
    fs.realpathSync.native(entry),
  );
  expect(grants.entries.map((entry) => entry.root).sort()).toEqual(
    physical.sort(),
  );
  expect(
    grants.records.map((entry) => entry.target?.operationPath).sort(),
  ).toEqual(physical.sort());
  expect(
    grants.records.every((entry) => entry.target?.linkOnly === false),
  ).toBe(true);
  const firstGrant = grants.records.find(
    (entry) => entry.target?.sourcePath === fs.realpathSync.native(first),
  )!;
  expect(
    isExistingSkillPathGranted(
      path.join(second, "SKILL.md"),
      new Set([firstGrant.target!.sourcePath]),
    ),
  ).toBe(false);
  expect(fs.readFileSync(path.join(outside, "SKILL.md"), "utf8")).toContain(
    "hidden",
  );
});

it("独立审查：namespace 导入只授权链接，改指向后旧 grant 与删除快照同时失效", async () => {
  const home = path.join(state.root, "import");
  const namespace = path.join(home, ".agents", "skills", "@external");
  const original = skill(
    path.join(state.root, "checkout-one", ".agents", "skills", "source"),
  );
  const replacement = skill(
    path.join(state.root, "checkout-two", ".agents", "skills", "source"),
  );
  fs.mkdirSync(namespace, { recursive: true });
  const alias = path.join(namespace, "imported");
  fs.symlinkSync(
    original,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const result = await scan(home);
  expect(result.skills).toHaveLength(1);
  const grants = prepareSkillScanGrants({
    skills: result.skills,
    managedSkillRoots: [],
    builtInSkills: [],
  });
  const target = grants.records[0]!.target!;
  expect(target).toMatchObject({ operationPath: alias, linkOnly: true });
  const roots = new Set(grants.entries.map((entry) => entry.root));
  expect(isExistingSkillPathGranted(path.join(alias, "SKILL.md"), roots)).toBe(
    true,
  );
  expect(isLocalSkillTargetCurrent(target)).toBe(true);

  fs.unlinkSync(alias);
  fs.symlinkSync(
    replacement,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  expect(isLocalSkillTargetCurrent(target)).toBe(false);
  expect(isExistingSkillPathGranted(path.join(alias, "SKILL.md"), roots)).toBe(
    false,
  );
  expect(fs.readFileSync(path.join(original, "SKILL.md"), "utf8")).toContain(
    "checkout-one",
  );
  expect(fs.readFileSync(path.join(replacement, "SKILL.md"), "utf8")).toContain(
    "checkout-two",
  );
});

it("独立审查：同名用户技能不继承内置身份或禁用状态，下一次请求重新拒绝损坏 bundle", async () => {
  const bundledRoot = path.join(state.root, "bundled");
  for (const name of ["cindy-skill-creator", "learn", "cindy-plugin-creator"])
    skill(path.join(bundledRoot, name));
  const userDataDir = path.join(state.root, "userData");
  const appDataDir = path.join(state.root, "appData");
  const prepared = await prepareBuiltInSkills({
    userDataDir,
    appDataDir,
    bundledRoot,
    homeDir: path.join(state.root, "builtin-home"),
    withSharedMutation: async (_names, operation) => operation(),
  });
  expect(prepared.projectionSafe).toBe(true);
  const descriptors = builtInSkillDescriptors(userDataDir, appDataDir);
  expect(descriptors).toHaveLength(3);
  const official = descriptors.find((entry) => entry.name === "learn")!;
  const user = skill(
    path.join(
      state.root,
      "user-home",
      ".agents",
      "skills",
      "@foreign",
      "learn",
    ),
  );
  const commands: AgentSkillCommand[] = [official.absolutePath, user].map(
    (folder) => ({
      kind: "agent-skill",
      name: "learn",
      source: "skill",
      builtIn: true,
      path: path.join(folder, "SKILL.md"),
    }),
  );
  await setCindySkillEnabled(official.absolutePath, false);
  const disabled = new Set(readDisabledSkillPaths(descriptors));
  const active = activeCindyBuiltInAgentSkills(
    commands,
    descriptors,
    (source) => !disabled.has(skillActivationKey(source)),
  );
  expect(active).toHaveLength(1);
  expect(active[0]).toMatchObject({ path: path.join(user, "SKILL.md") });
  expect(active[0]!.builtIn).toBeUndefined();
  expect(disabled.has(skillActivationKey(user))).toBe(false);

  fs.appendFileSync(
    path.join(official.absolutePath, "SKILL.md"),
    "合成完整性变化\n",
  );
  const nextDescriptors = builtInSkillDescriptors(userDataDir, appDataDir);
  expect(nextDescriptors).toEqual([]);
  const nextDisabled = new Set(readDisabledSkillPaths(nextDescriptors));
  const next = activeCindyBuiltInAgentSkills(
    commands,
    nextDescriptors,
    (source) => !nextDisabled.has(skillActivationKey(source)),
  );
  expect(next.every((entry) => entry.builtIn !== true)).toBe(true);
  expect(next.some((entry) => entry.path === path.join(user, "SKILL.md"))).toBe(
    true,
  );
});
