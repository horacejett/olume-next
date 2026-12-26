import type { SetupMigrationPlan, SetupMigrationSecretRef } from '../../../shared/setupMigration';

export function filterEffectiveSecrets(
  plan: SetupMigrationPlan,
  selected?: ReadonlySet<string>,
): SetupMigrationSecretRef[] {
  const items = plan.secrets?.items ?? [];
  if (!selected) return items;
  return items.filter((item) => {
    if (item.kind === 'provider') return selected.has(`provider:${item.ref}`);
    if (item.kind === 'mcp') return selected.has(`mcp:${item.ref}`);
    if (item.kind === 'plugin') {
      return (
        selected.has(item.ref) ||
        plan.plugins.some((plugin) => plugin.key === item.ref && plugin.state === 'present')
      );
    }
    return true;
  });
}

export function defaultSelection(plan: SetupMigrationPlan): string[] {
  return [
    ...plan.plugins,
    ...plan.skills,
    ...plan.settings,
    ...(plan.rendererPrefs ? [plan.rendererPrefs] : []),
    ...plan.providers,
    ...plan.mcpServers,
    ...plan.builtinTools,
    ...plan.access,
    ...(plan.secrets ? [plan.secrets] : []),
    ...(plan.sshHosts ?? []),
  ]
    .filter((item) => item.state === 'ready')
    .map((item) => item.key);
}
