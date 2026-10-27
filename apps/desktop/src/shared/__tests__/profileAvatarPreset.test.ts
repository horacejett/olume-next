import { describe, expect, it } from 'vitest';
import { isProfileAvatarPresetUrl, profileAvatarPresetUrl } from '../profileAvatarPreset';

describe('个人头像资源 URL 合同', () => {
  it.each(['http://localhost:8012', 'http://127.0.0.1:8012', 'http://[::1]:8012', 'https://account.example.invalid'])('按配置 origin 构造资源：%s', origin => {
    const url = profileAvatarPresetUrl(`${origin}/api/`, 'notionists-aria');
    expect(url).toBe(`${origin}/assets/avatars/notionists-aria.png`);
    expect(isProfileAvatarPresetUrl(url, origin)).toBe(true);
  });

  it.each(['', 'invalid', 'file:///account', 'http://account.example.invalid', 'https://user:secret@account.example.invalid'])('无合法服务端点时不生成头像：%s', endpoint => {
    expect(profileAvatarPresetUrl(endpoint, 'notionists-aria')).toBeNull();
    expect(isProfileAvatarPresetUrl('https://account.example.invalid/assets/avatars/notionists-aria.png', endpoint)).toBe(false);
  });

  it.each(['notionists-aria.png?x', 'notionists-aria.png#x', 'notionists-unknown.png', 'cindy.png', '%6eotionists-aria.png', '../avatars/notionists-aria.png'])('拒绝非精确资源路径：%s', path => {
    expect(isProfileAvatarPresetUrl(`https://account.example.invalid/assets/avatars/${path}`, 'https://account.example.invalid')).toBe(false);
  });
});
