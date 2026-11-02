/** 原打包器仅用于合成互操作；不向日志输出测试目录或包内容。 */
export function createLogger(_scope: string) {
  return { info(_message: string): void {} };
}
