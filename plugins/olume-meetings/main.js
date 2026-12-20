// 同源逻辑页只使用已发布的通用接口，所有录音、转写和生命周期均由插件接管。
void Promise.all([import('./service.js'), import('./bridge.js'), import('./plugin-host.js')]).then(
  ([{ MeetingService }, { serve, CHANNEL }, { createPluginHost }]) => {
    const name = CHANNEL + crypto.randomUUID();
    const channel = new BroadcastChannel(name);
    const service = new MeetingService(createPluginHost(cindy));
    let watching = false;
    let closed = false;
    // 用户切换到其他工作台时继续接收录音。归档提交且验证成功后才删除临时文件。
    async function watch() {
      if (watching || closed) return;
      watching = true;
      try {
        const status = await service.capture('status');
        if (closed) return;
        channel.postMessage({ type: 'recording', status });
        if (status.state === 'ready' && typeof status.id === 'string') {
          const result = await service.collectRecording(status.id);
          channel.postMessage({ type: 'archived', hash: result.meeting.hash });
          service.onChanged();
        } else if (status.state !== 'idle') setTimeout(watch, 1000);
      } catch {
        if (!closed) channel.postMessage({ type: 'recording-error' });
      } finally {
        watching = false;
      }
    }
    service.watchRecording = () => { void watch(); };
    serve(service, channel);
    cindy.onHostMessage((message) => {
      if (message.type === 'host-context-changed') service.delivery.revoke();
    });
    void navigator.locks.request(name, () => new Promise((resolve) => {
      window.addEventListener('pagehide', () => {
        closed = true;
        service.delivery.revoke();
        channel.close();
        resolve(undefined);
      }, { once: true });
    }));
  },
);
