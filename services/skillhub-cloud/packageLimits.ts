/** 总包预算沿原安装器；SKILL.md 单独限额避免把二进制当编辑内容。 */
export interface SkillPackageLimits {
  zipBytes: number;
  expandedBytes: number;
  entries: number;
  skillMarkdownBytes: number;
}

export const SKILL_PACKAGE_LIMITS: Readonly<SkillPackageLimits> = {
  zipBytes: 200 * 1024 * 1024,
  expandedBytes: 500 * 1024 * 1024,
  entries: 10_000,
  skillMarkdownBytes: 1024 * 1024,
};

export function packageLimits(
  overrides: Partial<SkillPackageLimits> = {},
): SkillPackageLimits {
  const limits = { ...SKILL_PACKAGE_LIMITS, ...overrides };
  for (const key of Object.keys(limits) as Array<keyof SkillPackageLimits>) {
    if (
      !Number.isSafeInteger(limits[key]) ||
      limits[key] <= 0 ||
      limits[key] > SKILL_PACKAGE_LIMITS[key]
    ) {
      throw new Error(`Skill 包限额无效：${key}`);
    }
  }
  return limits;
}
