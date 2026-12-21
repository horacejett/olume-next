import type { DiscordIM } from '@cindy/im';
import type { ImOrchestratorConfig } from '../shared/types';
import { buildDiscordAdapterCore, type DiscordAdapterOptions } from './adapterCore';
import { desktopDiscordAdapterPorts } from './adapter.desktop';

export function buildDiscordAdapter(
  discordIm: DiscordIM,
  config: ImOrchestratorConfig,
  options: DiscordAdapterOptions = {},
) {
  const adapter = buildDiscordAdapterCore(discordIm, config, desktopDiscordAdapterPorts, options);
  // BOT 自有连接尚未提供独立的持久队列，保留已有实时消息发送。
  if (options.companionBotId) adapter.output = { kind: 'rich-card', im: discordIm };
  return adapter;
}
