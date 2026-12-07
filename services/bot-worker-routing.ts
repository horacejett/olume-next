export const BOT_CLOUD_WEB_SOCKET_PATH = '/v1/ws';

/** 当前 BOT 公网地址同时用于一体宿主和独立进程。 */
export function isBotCloudHttpPath(pathname: string): boolean {
  return pathname.startsWith('/v1/') || pathname.startsWith('/objects/') ||
    pathname.startsWith('/public/avatars/') || pathname === '/api/oss/presign-put' ||
    pathname === '/chat-invite/join';
}
