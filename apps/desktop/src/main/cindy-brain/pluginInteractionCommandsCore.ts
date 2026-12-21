import { AsyncLocalStorage } from 'node:async_hooks';
import { throwIpcError } from '../utils/ipcValidate.js';

export interface PluginInteractionAuthority {
  owner(): string | null;
  profileHoldGeneration(): number;
  assertWritable(): void;
}

type Guard = () => void;
const interaction = new AsyncLocalStorage<Guard>();

export function currentPluginInteractionGuard() { return interaction.getStore(); }

export function runImmediatePluginInteraction<T>(check: Guard, operation: () => T): T {
  check();
  return interaction.run(check, operation);
}

export function requireCurrentPluginInteraction(): void {
  interaction.getStore()?.();
}

export function isCurrentPluginInteraction(): boolean {
  try { requireCurrentPluginInteraction(); return true; } catch { return false; }
}

export function capturePluginInteraction(authority: PluginInteractionAuthority, target: Guard): Guard {
  authority.assertWritable();
  const owner = authority.owner();
  const generation = authority.profileHoldGeneration();
  const outer = interaction.getStore();
  const check = () => {
    outer?.();
    authority.assertWritable();
    if (owner === null || authority.owner() !== owner || authority.profileHoldGeneration() !== generation)
      throwIpcError('PRECONDITION_FAILED', 'Plugin interaction expired');
    target();
  };
  check();
  return check;
}

export function runPluginInteraction<T>(check: Guard, operation: () => Promise<T>): Promise<T> {
  check();
  return interaction.run(check, async () => {
    const result = await operation();
    check();
    return result;
  });
}

export async function confirmPluginInteraction(confirm: () => Promise<boolean>, current: () => boolean) {
  if (!current()) return undefined;
  const decision = await confirm();
  return current() ? decision : undefined;
}
