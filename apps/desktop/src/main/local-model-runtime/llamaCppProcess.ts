// Copyright 2026 XD Inc. Apache-2.0. OLUME 适配 makecindy/cindy v0.1.198 llamaCppProcess.ts。
/** OLUME 独占管道，异常退出时用 EOF 清理自己的进程组。参数按位置传递，不拼入 Shell 源码。 */
export const LLAMACPP_OWNER_GUARD = `
exec 3<&0
"$@" 3<&- </dev/null &
server=$!
(/bin/cat <&3 >/dev/null; kill -KILL -$$) &
trap 'kill -TERM "$server" 2>/dev/null; wait "$server"; kill -KILL -$$' TERM INT
wait "$server"
kill -KILL -$$
`;

export function llamaCppProcessCommand(
  binary: string,
  args: string[],
  platform = process.platform,
) {
  return platform === 'win32'
    ? { binary, args }
    : { binary: '/bin/sh', args: ['-c', LLAMACPP_OWNER_GUARD, 'olume-llamacpp', binary, ...args] };
}
