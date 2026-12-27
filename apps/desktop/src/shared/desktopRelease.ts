/** 公开发行信息。安装包由用户在浏览器中选择下载，不进入热更队列。 */
export type DesktopRelease =
  | { status: 'unsupported' | 'unavailable' | 'empty' }
  | { status: 'current' | 'available'; version: string; pageUrl: string };
