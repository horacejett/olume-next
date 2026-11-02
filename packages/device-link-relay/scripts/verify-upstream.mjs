import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const manifest = JSON.parse(
  await readFile(new URL("UPSTREAM.json", root), "utf8"),
);
for (const [file, expected] of Object.entries(manifest.files)) {
  const digest = createHash("sha256")
    .update(await readFile(new URL(file, root)))
    .digest("hex");
  if (digest !== expected) throw new Error(`上游原文件已改变：${file}`);
}
console.log(
  `已核验 ${Object.keys(manifest.files).length} 个原文件与 ${manifest.commit} 一致`,
);
