import type { SharedTaskInvitationApp } from '@cindy/device-link';

/** 分享网页的手机构建提示；桌面原生唤起始终使用 olume-next。 */
export function invitationLinkApp(): SharedTaskInvitationApp {
  const region = import.meta.env.VITE_CINDY_AUTH_REGION;
  return region === 'cn' ? 'olumecn' : region === 'dev' ? 'olumedev' : 'olume';
}
