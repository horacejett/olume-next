import type { Execution } from "./state.ts";

/** 保留旧 JSON 的 completed 字段，对外使用 v121 的状态名称。 */
interface ExecutionStatusInput {
  status: Execution["status"] | "succeeded" | "stopping";
  stopRequested?: true;
}
export function executionStatus(execution: ExecutionStatusInput) {
  if (execution.stopRequested) return "stopping";
  return execution.status === "completed" ? "succeeded" : execution.status;
}

/** 已领取的执行等待宿主确认；未领取的执行可以直接取消。 */
export function requestExecutionStop(execution: Execution) {
  if (execution.status === "running") execution.stopRequested = true;
  else {
    execution.status = "cancelled";
    execution.epoch++;
  }
}
