// 桌面不编译 JS。只声明复用自 apps/host/src/control.mjs 的传输函数，调用方须自行核验返回值。
declare module '*/control.mjs' {
  export function controlRequest(
    profile: string,
    endpoint: { readonly pid: number; readonly baseUrl: string; readonly instanceId: string },
    pathname: string,
    body: unknown,
    timeoutMs?: number,
    headers?: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  export function openControlEvents(
    profile: string,
    endpoint: Parameters<typeof controlRequest>[1],
    query: string,
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<Response>;
}
