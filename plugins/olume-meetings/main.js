// 宿主以经典 script 加载入口；按需加载同源模块，不需要 Node 或网络能力。
void Promise.all([import('./service.js'), import('./bridge.js')]).then(
  ([{ MeetingService }, { serve, CHANNEL }]) => {
    const channel = new BroadcastChannel(CHANNEL);
    const service = new MeetingService(cindy);
    serve(service, channel);
    cindy.onHostMessage((message) => {
      if (message.type === 'host-context-changed') {
        service.delivery.revoke();
        channel.postMessage({ type: 'locale-changed' });
      }
    });
  },
);
