/** 文件导出、导入和桌面系统关联共享的格式标识。 */
export const PLUGIN_FILE_EXT = '.olume';
export const SHARE_FILE_EXT = '.olumeshare';
export const PLUGIN_FILE_EXTS = [PLUGIN_FILE_EXT, '.cindy'] as const;
export const SHARE_FILE_EXTS = [SHARE_FILE_EXT, '.cshare', '.xdtshare'] as const;

export const PLUGIN_MIME_TYPE = 'application/x-olume-plugin';
export const SHARE_MIME_TYPE = 'application/x-olume-session-share';
export const PLUGIN_MIME_TYPES: readonly string[] = [PLUGIN_MIME_TYPE, 'application/x-xd-cindy'];
export const SHARE_MIME_TYPES: readonly string[] = [SHARE_MIME_TYPE, 'application/x-xd-cshare'];

export const PLUGIN_IMPORT_FILTER_EXTENSIONS = PLUGIN_FILE_EXTS.map((extension) => extension.slice(1));

export function isPluginPackagePath(fileName: string): boolean {
  const lower = fileName.toLowerCase();
  return PLUGIN_FILE_EXTS.some((extension) => lower.endsWith(extension));
}
