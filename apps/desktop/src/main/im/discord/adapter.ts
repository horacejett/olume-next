import type { DiscordIM } from '@cindy/im';
import type { ImOrchestratorConfig } from '../shared/types';
import { buildDiscordAdapterCore, type DiscordAdapterOptions } from './adapterCore';
import { desktopDiscordAdapterPorts } from './adapter.desktop';

export function buildDiscordAdapter(
  discordIm: DiscordIM,
  config: ImOrchestratorConfig,
  options: DiscordAdapterOptions = {},
) {
  return buildDiscordAdapterCore(discordIm, config, desktopDiscordAdapterPorts, options);
}
