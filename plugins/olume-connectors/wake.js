// 宿主可能正从另一窗口启动插件。逻辑页就绪后再发第一条目录请求。
export async function wakeConnector(fetcher = fetch) {
  const signal = AbortSignal.timeout(12_000);
  try {
    while (!signal.aborted) {
      const response = await fetcher('/wake', { method: 'POST', signal });
      if (!response.ok) return false;
      const { state } = await response.json();
      if (state === 'running') return true;
      if (state !== 'starting') return false;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  } catch {
    // 由调用方显示连接器的中文状态。
  }
  return false;
}
