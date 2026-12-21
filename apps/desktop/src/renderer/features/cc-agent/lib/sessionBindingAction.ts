export interface BindingActionTarget {
  deviceLinkDeviceId?: string | null;
}

export async function readBindingActionState(
  sessionId: string,
  session?: BindingActionTarget,
): Promise<'attached' | 'unbound' | 'unavailable'> {
  // 远端会话只能由该设备自己的宿主确认接管状态。
  if (session?.deviceLinkDeviceId) return 'unavailable';
  try {
    const { attached } = await window.electronAPI.binding.resolveSession(sessionId);
    if (attached === true) return 'attached';
    if (attached === false) return 'unbound';
  } catch {
    return 'unavailable';
  }
  return 'unavailable';
}
