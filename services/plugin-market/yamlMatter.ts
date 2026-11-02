import matter from "gray-matter";

/** 公共上传不能启用 gray-matter 的 JavaScript frontmatter 引擎。 */
export function yamlMatter(content: string) {
  const text = content.replace(/^\uFEFF/, "");
  if (text.startsWith("---") && !/^---(?:yaml)?[ \t]*\r?\n/.test(text)) {
    throw new Error("SKILL.md 只接受 YAML frontmatter");
  }
  return matter(text, { language: "yaml" });
}
