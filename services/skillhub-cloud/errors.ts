export class SkillHubError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message = code,
  ) {
    super(message);
    this.name = "SkillHubError";
  }
}

export function requireSkillHub(
  condition: unknown,
  status = 400,
  code = "INVALID_PARAMS",
  message = code,
): asserts condition {
  if (!condition) throw new SkillHubError(status, code, message);
}
