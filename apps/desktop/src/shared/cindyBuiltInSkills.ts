export const CINDY_SKILL_CREATOR_NAME = 'olume-skill-creator';
export const CINDY_LEARN_NAME = 'learn';
export const CINDY_PLUGIN_CREATOR_NAME = 'olume-plugin-creator';

export const OLUME_DEFAULT_SKILL_NAMES = [
  'prompt-clarifier',
  'guizang-ppt-skill',
] as const;

export const OLUME_OFFICE_SKILL_NAMES = ['docx', 'pdf', 'pptx', 'xlsx'] as const;

export const CINDY_BUILT_IN_SKILL_NAMES = [
  CINDY_SKILL_CREATOR_NAME,
  CINDY_LEARN_NAME,
  CINDY_PLUGIN_CREATOR_NAME,
  ...OLUME_DEFAULT_SKILL_NAMES,
  ...OLUME_OFFICE_SKILL_NAMES,
] as const;

export const CINDY_LEARN_SOURCE_DESCRIPTION =
  "Distill a reusable OLUME Skill from the current task, a described workflow, or a SkillHub skill through OLUME's review flow when the user directly invokes /learn or /skill:learn in Pi.";

export function legacyBuiltInSkillName(name: string): string {
  if (name === CINDY_SKILL_CREATOR_NAME) return 'cindy-skill-creator';
  if (name === CINDY_PLUGIN_CREATOR_NAME) return 'cindy-plugin-creator';
  return name;
}

export function builtInSkillNameFromCommand(command: string): string | undefined {
  const name = command.replace(/^(?:olume|cindy):/, '');
  return CINDY_BUILT_IN_SKILL_NAMES.find(
    (candidate) => candidate === name || legacyBuiltInSkillName(candidate) === name,
  );
}

/** Identify OLUME-owned metadata without treating another vendor's Skill Creator as official. */
export function isCindyBuiltInSkillMetadata(skill: {
  builtIn?: boolean;
  name: string;
  description?: string;
  scope?: string;
}): boolean {
  return skill.builtIn === true && builtInSkillNameFromCommand(skill.name) !== undefined;
}
