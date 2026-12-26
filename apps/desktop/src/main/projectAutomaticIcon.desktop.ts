import type { RemoteFileBrowserManager } from './file-browser/remote.js';
import {
  configureProjectIconRuntime,
  readCachedLocalAutomaticProjectIcon,
  resolveAutomaticProjectIcon,
  resolveLocalAutomaticProjectIconEntry,
} from './projectAutomaticIcon.js';
import { guardedOutboundFetch } from './maker-host/outbound-fetch.js';

// 由桌面启动入口提供端口。本地项目和 IPC 注册无需提前加载 SSH 运行时。
export function setupProjectIconRuntime(getRemoteFileBrowser: () => Pick<RemoteFileBrowserManager, 'request'>) {
  configureProjectIconRuntime({
    fetch: guardedOutboundFetch,
    readRemote: (host, workdir, relPath, beforeSend) =>
      getRemoteFileBrowser().request(
        host,
        'readFileChunk',
        { workdir, relPath, offset: 0, length: 1024 * 1024 },
        { beforeSend },
      ),
  });
}

export { readCachedLocalAutomaticProjectIcon, resolveAutomaticProjectIcon, resolveLocalAutomaticProjectIconEntry };
