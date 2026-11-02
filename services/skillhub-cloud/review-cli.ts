/** 本机审核 CLI：JSON 只接受显式动作和精确状态修订，不自动批准或上架。 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { sendReviewCommand, type ReviewCommand } from "./review-control.ts";
const [dataDir, commandFile] = process.argv.slice(2);
if (!dataDir || !path.isAbsolute(dataDir))
  throw Error(
    "用法：review-cli /绝对 SkillHub 数据目录 [审核命令.json]；缺省仅列待审",
  );
const command: ReviewCommand = commandFile
  ? JSON.parse(readFileSync(commandFile, "utf8"))
  : { action: "pending" };
const result = await sendReviewCommand(
  path.join(dataDir, "review.sock"),
  command,
);
console.log(JSON.stringify(result, null, 2));
