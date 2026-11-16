import { isPluginPackagePath } from '../../shared/fileTypes.js';

/** 从启动参数末尾查找系统交给 OLUME 的插件包，兼容旧版扩展名。 */
export function findCindyFileInArgv(argv: string[]): string | null {
  for (let i = argv.length - 1; i >= 1; i--) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    if (isPluginPackagePath(arg)) return arg;
  }
  return null;
}
