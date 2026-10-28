#!/usr/bin/env node
// 演示启动只复用标准 restart 管线；不接受可覆写隔离边界的额外参数。
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export function demoLaunchOptions(argv, inheritedEnv = process.env) {
  const region = argv.find(arg => arg.startsWith('--region='))?.slice(9);
  if (!['cn', 'global'].includes(region) || argv.some(arg => arg !== `--region=${region}`)) {
    throw new Error('请显式选择与手机账号相同的区域：--region=cn 或 --region=global');
  }
  const env = { ...inheritedEnv };
  // 不继承宿主的 profile、设备、端点或模型授权；登录由演示账号正常完成。
  for (const key of Object.keys(env)) {
    if (/^(XDT_|VITE_|CINDY_|EXPO_PUBLIC_|ANTHROPIC_|OPENAI_|AZURE_OPENAI_|GOOGLE_API_KEY$|GEMINI_API_KEY$|CODEX_HOME$|CLAUDE_CONFIG_DIR$)/.test(key)) delete env[key];
  }
  env.OLUME_DEMO_DEVICE_NAME = `OLUME Demo PC${region === 'cn' ? ' CN' : ''}`;
  env.XDT_CDP_PORT = '9339';
  return {
    args: ['--wait-ready', `--region=${region}`, '--isolated=olume-demo-20261029', '--isolated-auth', '--passive'],
    env,
  };
}

const script = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  const root = path.resolve(path.dirname(script), '..');
  const { args, env } = demoLaunchOptions(process.argv.slice(2).filter(arg => arg !== '--'));
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/desktop-restart-runner.mjs'), ...args], {
    cwd: root, env, stdio: 'inherit',
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
