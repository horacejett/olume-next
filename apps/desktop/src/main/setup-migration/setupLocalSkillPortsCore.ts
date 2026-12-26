import type { SetupSnapshotSkill } from '@cindy/device-link';
import type { ScanResult, Skill } from '../skillhub/scanner.js';

export type SetupPreviewSkill = Pick<SetupSnapshotSkill, 'name' | 'catalogScope' | 'enabled'> & {
  origin?: SetupSnapshotSkill['origin'];
};
export type TargetSkillFact = { enabled: boolean; conflict?: false } | { conflict: true };

function isGlobalSetupSkill(skill: Skill): boolean {
  return skill.scope === 'global' && skill.kind === 'skill' && !skill.builtIn && !skill.managedByPlugin;
}

function isCatalogOrigin(origin: string | null | undefined): boolean {
  return origin === 'installed' || origin === 'published';
}

function isSameSkillSource(skill: Skill, wanted: SetupPreviewSkill): boolean {
  const entry = skill.registryEntry;
  if (wanted.catalogScope) {
    return skill.registrySkillName === wanted.name && entry?.catalogScope === wanted.catalogScope;
  }
  if (isCatalogOrigin(wanted.origin)) {
    return skill.registrySkillName === wanted.name && isCatalogOrigin(entry?.origin) && !entry?.catalogScope;
  }
  return !entry?.catalogScope && !isCatalogOrigin(entry?.origin);
}

export function setupGlobalSkills(skills: readonly Skill[], requireUnique?: string): Skill[] {
  const byName = new Map<string, Skill>();
  for (const skill of skills) {
    if (!isGlobalSetupSkill(skill)) continue;
    const name = skill.registrySkillName ?? skill.name;
    if (requireUnique === name && byName.has(name)) throw new Error('发现多个同名技能，请先确认来源。');
    if (!byName.has(name)) byName.set(name, skill);
  }
  return [...byName.values()];
}

export function setupLocalSkillState(list: () => Promise<readonly Skill[]>) {
  return async (wanted: readonly SetupPreviewSkill[] = []): Promise<Map<string, TargetSkillFact>> => {
    const skills = await list();
    if (wanted.length === 0) {
      return new Map(setupGlobalSkills(skills).map((skill) => [
        skill.registrySkillName ?? skill.name,
        { enabled: skill.cindyEnabled !== false },
      ]));
    }
    const eligible = skills.filter(isGlobalSetupSkill);
    const states = new Map<string, TargetSkillFact>();
    for (const item of wanted) {
      const sameName = eligible.filter((skill) => (skill.registrySkillName ?? skill.name) === item.name);
      if (sameName.length === 0) continue;
      const sameSource = sameName.filter((skill) => isSameSkillSource(skill, item));
      if (sameSource.length > 0) {
        states.set(item.name, { enabled: sameSource.some((skill) => skill.cindyEnabled !== false) });
      } else {
        states.set(item.name, { conflict: true });
      }
    }
    return states;
  };
}

export async function scanSetupHostSkills(scanHostSkills?: () => Promise<unknown>): Promise<Skill[]> {
  const result = await scanHostSkills?.() as (Partial<ScanResult> & { success?: boolean }) | undefined;
  if (result?.success !== true || !Array.isArray(result.skills) || result.sources?.some(
    source => source.scope === 'global' && source.kind === 'skill' && source.status.state === 'error',
  )) {
    throw Object.assign(new Error('无法读取主机的技能列表。'), { code: 'SKILL_SCAN_FAILED' });
  }
  return result.skills;
}

export function projectSetupSkills(skills: readonly Skill[]): SetupSnapshotSkill[] {
  return setupGlobalSkills(skills).map((skill) => ({
    name: skill.registrySkillName ?? skill.name,
    version: skill.registryEntry?.version ?? null,
    catalogScope: skill.registryEntry?.catalogScope ?? null,
    origin: skill.registryEntry?.origin ?? null,
    enabled: skill.cindyEnabled !== false,
  }));
}
