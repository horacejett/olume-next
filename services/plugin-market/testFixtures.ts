import JSZip from "jszip";
export const manifest = {
  schemaVersion: 3,
  minCindyVersion: "0.1.121",
  id: "hello-market",
  name: "市场测试",
  version: "1.0.0",
  entry: "main.js",
  card: {},
};
export async function packageBytes(
  fields: Record<string, unknown> = {},
  files: Record<string, string | Buffer> = {},
  prefix = "",
) {
  const zip = new JSZip();
  zip.file(prefix + "ghost.json", JSON.stringify({ ...manifest, ...fields }));
  zip.file(prefix + "main.js", "// 合成插件，不执行");
  for (const [name, value] of Object.entries(files))
    zip.file(prefix + name, value);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
}
