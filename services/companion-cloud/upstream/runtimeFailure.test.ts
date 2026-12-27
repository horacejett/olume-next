/**
 * 摘自 makecindy/cindy v0.1.206 (ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)
 * apps/desktop/src/main/maker-ipc/__tests__/botGroupRuntimeFailure.test.ts，Apache-2.0。
 */
import { expect, it } from "vitest";
import { readBotGroupRuntimeFailureDetail } from "./runtimeFailure.ts";

it('accepts only exact public codes from stored failure details', () => {
  expect(readBotGroupRuntimeFailureDetail('cindy-runtime-error:IMAGE_INPUT_UNSUPPORTED')).toBe('IMAGE_INPUT_UNSUPPORTED');
  for (const value of ['raw private error', 'cindy-runtime-error:secret-token', 'cindy-runtime-error:AUTH_REQUIRED private data', null]) {
    expect(readBotGroupRuntimeFailureDetail(value)).toBeUndefined();
  }
});
