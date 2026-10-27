/** 旧版 OLume 的 Notionists 头像顺序；主进程和渲染层共用。 */
export const PRESET_AVATAR_IDS = [
  'notionists-aria',
  'notionists-milo',
  'notionists-nova',
  'notionists-leo',
  'notionists-sage',
  'notionists-ivy',
  'notionists-felix',
  'notionists-luna',
  'notionists-theo',
  'notionists-zoe',
  'notionists-kai',
  'notionists-maya',
  'notionists-orion',
  'notionists-wren',
  'notionists-ezra',
  'notionists-iris',
  'notionists-ronan',
  'notionists-cleo',
  'notionists-silas',
  'notionists-hazel',
  'notionists-jasper',
  'notionists-lena',
  'notionists-amir',
  'notionists-nadia',
  'notionists-bruno',
  'notionists-suki',
  'notionists-oscar',
  'notionists-freya',
  'notionists-dante',
  'notionists-vera',
] as const;

export type PresetAvatarId = (typeof PRESET_AVATAR_IDS)[number];

export function isPresetAvatarId(value: unknown): value is PresetAvatarId {
  return typeof value === 'string' && PRESET_AVATAR_IDS.some(id => id === value);
}
