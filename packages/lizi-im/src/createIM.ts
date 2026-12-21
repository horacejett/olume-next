/**
 * createIM — aggregate factory.
 * ---------------------------------------------------------------------------
 * Combines a list of BaseIM channels into a single IM facade with init /
 * dispose / registerIpc. Per-channel errors are isolated via Promise.allSettled
 * so one failing channel does not block the others.
 */

export interface IM {
  init(requireReady?: boolean): Promise<void>;
  dispose(requireClosed?: boolean): Promise<void>;
  registerIpc(): void;
}

type Channel = IM & { initStrict?(): Promise<void> };

export function createIM(channels: readonly Channel[]): IM {
  let retiring = false;
  let retirement: Promise<void> | undefined;
  async function run(method: 'init' | 'dispose', strict: boolean) {
    if (strict && method === 'init' && channels.some(channel => !channel.initStrict))
      throw new Error('IM_TRANSPORT_START_UNCONFIRMED');
    const results = await Promise.allSettled(channels.map(async channel => {
      if (!strict) return channel[method]();
      if (method === 'init') return channel.initStrict!();
      return channel.dispose(true);
    }));
    if (strict && results.some(result => result.status === 'rejected')) {
      throw new Error(method === 'init' ? 'IM_TRANSPORT_START_UNCONFIRMED' : 'IM_TRANSPORT_CLOSE_UNCONFIRMED');
    }
  }
  return {
    init: (strict = false) => retiring ? Promise.reject(new Error('IM_TRANSPORT_RETIRING')) : run('init', strict),
    dispose(strict = false) {
      if (retirement) return retirement;
      if (!strict && !retiring) return run('dispose', false);
      retiring = true;
      retirement = run('dispose', true).then(() => { retiring = false; }).finally(() => { retirement = undefined; });
      return retirement;
    },
    registerIpc: () => {
      for (const c of channels) c.registerIpc();
    },
  };
}
