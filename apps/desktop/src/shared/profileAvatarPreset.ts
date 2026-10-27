import { PRESET_AVATAR_IDS, type PresetAvatarId } from './presetAvatarIds';

/** 个人预设只使用账户服务公开 origin 下的固定资源，不拼接 renderer 提供的 URL。 */
export function profileAvatarPresetUrl(endpoint: string, id: PresetAvatarId): string | null {
  try {
    const url = new URL(endpoint);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    )
      return null;
    return `${url.origin}/assets/avatars/${id}.png`;
  } catch {
    return null;
  }
}

export function isProfileAvatarPresetUrl(value: unknown, endpoint: string): value is string {
  return (
    typeof value === 'string' &&
    PRESET_AVATAR_IDS.some((id) => value === profileAvatarPresetUrl(endpoint, id))
  );
}
