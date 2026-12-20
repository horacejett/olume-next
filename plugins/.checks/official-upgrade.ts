// 基于 release-0.1.2/host-install.ts 及 plugins/olume-knowledge/tests/package.test.ts。
// 从发行工作树加载同一版本的安装器、快照进程及授权收据；绝不触碰用户配置。
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

// 参数为宿主源码目录、旧版归档、待测归档。只加载开发者指定的本地宿主源码。
const [, , release, oldPackage, candidate, mode] = process.argv;
assert(
  release && oldPackage && candidate && ["patch", "legacy"].includes(mode),
  "用法：official-upgrade.ts 宿主源码目录 旧包 新包 patch|legacy",
);
const file = (path: string) =>
  pathToFileURL(resolve(release, "apps/desktop/src", path)).href;
const hash = async (p: string) =>
  createHash("sha256")
    .update(await readFile(p))
    .digest("hex");
const titles = new Map([
  ["olume-meetings", "会议"],
  ["olume-knowledge", "知识库"],
  ["olume-connectors", "连接器"],
]);

async function verify() {
  const {
    GhostManager,
  }: typeof import("../../apps/desktop/src/main/cindy-brain/GhostManager.js") =
    await import(file("main/cindy-brain/GhostManager.ts"));
  const {
    runGhostSnapshotWorkerRequest,
  }: typeof import("../../apps/desktop/src/main/cindy-brain/ghostSnapshotWorkerProcess.js") =
    await import(file("main/cindy-brain/ghostSnapshotWorkerProcess.ts"));
  const {
    ghostInstallApprovalToken,
    ghostPermissionProjectionFingerprint,
    ghostPermissionItems,
  }: typeof import("../../apps/desktop/src/shared/ghost.js") = await import(
    file("shared/ghost.ts")
  );
  const {
    evaluateGhostInstallConsent,
  }: typeof import("../../apps/desktop/src/shared/ghostInstallConsent.js") =
    await import(file("shared/ghostInstallConsent.ts"));
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "olume-standalone-")),
  );
  try {
    const make = (root: string) =>
      new GhostManager({
        getRootDir: () => join(directory, root),
        getLocale: () => "zh-CN",
        mutateSnapshot: async ({ parentDir, ...request }) =>
          runGhostSnapshotWorkerRequest(request, parentDir),
      });
    const manager = make("upgrade");
    const prior = await manager.install(oldPackage, {
      expectedPackageSha256: await hash(oldPackage),
    });
    assert(
      "ghost" in prior,
      "rejection" in prior ? prior.rejection.reason : "",
    );
    const original = prior.ghost;
    const instance = original.instanceKey!;
    const approval = ghostInstallApprovalToken(original.approval);
    assert(instance && approval);
    const oldMain = join(original.dir, original.manifest.entry);
    const oldHash = await hash(oldMain);
    const reviewed = await manager.inspect(candidate);
    assert(
      "packageSha256" in reviewed,
      "rejection" in reviewed ? reviewed.rejection.reason : "",
    );
    assert.equal(reviewed.packageSha256, await hash(candidate));
    const previous = original.manifest;
    const next = reviewed.manifest;
    assert.equal(next.id, previous.id);
    assert(titles.has(next.id));
    const freshConsent = evaluateGhostInstallConsent(null, next);
    assert(freshConsent?.kind === "install");
    assert.equal(freshConsent.name, titles.get(next.id));
    assert(
      freshConsent.permissions.some((item) => item.key === "node:execute"),
    );
    const consent = evaluateGhostInstallConsent(original, next);
    // 比较宿主实际展示的权限和原始方法范围，避免只查密钥名称而漏掉方法扩权。
    if (mode === "patch") {
      assert.equal(consent, null);
      assert.equal(
        ghostPermissionProjectionFingerprint(next),
        ghostPermissionProjectionFingerprint(previous),
      );
      assert.deepEqual(
        next.node?.secretBindings,
        previous.node?.secretBindings,
      );
      assert.deepEqual(next.tools, previous.tools);
      assert.equal(next.minCindyVersion, previous.minCindyVersion);
    } else {
      assert(consent?.kind === "update" && consent.added.length > 0);
      assert.equal(consent.name, titles.get(next.id));
    }
    const opts = {
      expectedPackageSha256: reviewed.packageSha256,
    };
    const update = { ...opts, expectedInstalledApproval: approval };
    const failure = "模拟插件更新提交失败";
    const rejected = await manager.update(candidate, {
      ...update,
      beforePackageCommit: () => {
        throw new Error(failure);
      },
    });
    assert.deepEqual(rejected, { rejection: { code: "io", reason: failure } });
    const recovered = manager.findInstalledInstance(instance);
    assert(recovered);
    assert.equal(recovered.manifest.version, original.manifest.version);
    assert.equal(recovered.enabled, original.enabled);
    assert.equal(ghostInstallApprovalToken(recovered.approval), approval);
    assert.equal(await hash(oldMain), oldHash);
    const updated = await manager.update(candidate, update);
    assert(
      "ghost" in updated,
      "rejection" in updated ? updated.rejection.reason : "",
    );
    assert.equal(updated.ghost.instanceKey, instance);
    assert.equal(updated.ghost.manifest.id, original.manifest.id);
    const loaded = make("upgrade")
      .list()
      .find((item) => item.instanceKey === instance);
    assert(loaded);
    assert.equal(loaded.approval?.state, "approved");
    const m = loaded.manifest;
    assert.equal(m.version, updated.ghost.manifest.version);
    assert.equal(m.name, titles.get(m.id));
    assert.equal(m.mainView?.title, m.name);
    if (m.panel) assert.equal(m.panel.title, m.name);
    assert(!Object.hasOwn(m, "imEntranceMetadata"));
    if (m.tools?.length) {
      assert(m.whenToUse && m.whenToUse !== m.description);
      assert.match(
        m.whenToUse,
        m.id === "olume-knowledge" ? /检索.*引用/ : /平台.*操作/,
      );
    }
    assert.notEqual(m.version, original.manifest.version);
    const cn = /\p{Script=Han}/u;
    for (const text of [
      m.name,
      m.description,
      m.releaseNotes,
      m.mainView?.title,
    ])
      assert.match(text ?? "", cn);
    const bindings = m.node?.secretBindings?.map((b) => b.key) ?? [];
    for (const b of original.manifest.node?.secretBindings ?? [])
      assert(bindings.includes(b.key), b.key);
    for (const entry of [
      m.entry,
      m.mainView?.html,
      m.settingsHtml,
      m.panel?.html,
      m.node?.entry,
    ]) {
      if (entry)
        assert((await readFile(join(loaded.dir, entry))).length, entry);
    }
    const clean = await make("fresh").install(candidate, opts);
    assert(
      "ghost" in clean,
      "rejection" in clean ? clean.rejection.reason : "",
    );
    assert.equal(clean.ghost.manifest.version, m.version);
    console.log(
      JSON.stringify({
        mode,
        permissions: ghostPermissionItems(m).length,
        newPermissions: consent?.kind === "update" ? consent.added.length : 0,
        id: m.id,
        from: original.manifest.version,
        version: m.version,
        name: m.name,
        title: m.mainView?.title,
        bindings,
        sha256: reviewed.packageSha256,
        checks: ["rollback", "update", "restart", "fresh"],
      }),
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
void verify();
