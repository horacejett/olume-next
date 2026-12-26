// Bind only the personal settings-page IPC. Independent BOT connections do not
// register these channels and never enter this lifecycle.
type Change = <T>(disconnect: boolean, run: () => T | Promise<T>) => Promise<T>;
type Channel = 'feishu' | 'wecom';
const changes = new Map<Channel, Change>();

export function watchPersonalConnection(channel: Channel, change: Change): () => void {
  changes.set(channel, change);
  return () => {
    if (changes.get(channel) === change) changes.delete(channel);
  };
}

export function routePersonalConnectionCall<T>(name: string, run: () => T | Promise<T>): T | Promise<T> {
  const channel = name === 'feishuBot:clear' || name === 'feishuBot:save' ? 'feishu'
    : name === 'wecomBot:disconnect' || name === 'wecomBot:set-config' ? 'wecom' : null;
  const change = channel && changes.get(channel);
  return change ? change(name === 'feishuBot:clear' || name === 'wecomBot:disconnect', run) : run();
}

// QR registration saves credentials in the background, after the IPC that
// started polling has returned. Reconcile the actual stored identity on success.
export async function personalConnectionRegistered(name: string, payload: unknown): Promise<void> {
  if ((payload as { status?: unknown } | null)?.status !== 'success') return;
  const channel = name === 'feishuBot:registration-status' ? 'feishu'
    : name === 'wecomBot:registration-status' ? 'wecom' : null;
  if (channel) await changes.get(channel)?.(false, () => {});
}

export async function personalConnectionAdopted(channel: Channel): Promise<void> {
  await changes.get(channel)?.(true, () => {});
}
