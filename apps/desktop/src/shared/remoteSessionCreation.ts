import { z } from 'zod';

export const remoteSessionCreationSchema = z.object({
  title: z.string().max(500).optional(),
  projectDir: z.string().trim().min(1).max(4096).nullable().optional(),
  workingDir: z.string().trim().min(1).max(4096).optional(),
  useWorktree: z.boolean().optional(),
  agentKind: z.enum(['claude-code', 'codex', 'pi']).optional(),
  model: z.string().min(1).max(512).optional(),
  effort: z.enum(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']).optional(),
  fast: z.union([z.boolean(), z.literal('ultrafast')]).optional(),
  permissionMode: z.enum(['ask', 'default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']),
}).strict();
export type RemoteSessionCreation = z.infer<typeof remoteSessionCreationSchema>;

export function creationOperation(input: RemoteSessionCreation): string {
  const parsed = remoteSessionCreationSchema.parse(input);
  return `create:${JSON.stringify(parsed)}`;
}

// 对端回执只保留当前宿主能验证的普通任务信息。
export const remoteSessionCreatedSchema = z.object({
  targetSessionId: z.uuid(),
  agentKind: remoteSessionCreationSchema.shape.agentKind.unwrap(),
  targetTitle: z.string().nullable(),
  projectDir: z.string().nullable(),
  workspaceKind: z.enum(['project', 'dialogue']),
  workingDir: z.string(),
  worktreePath: z.string().nullable(),
  worktreeBaseRef: z.string().optional(),
  model: z.string().min(1),
  providerId: z.string().nullable(),
  effort: remoteSessionCreationSchema.shape.effort.unwrap().nullable(),
  fastMode: remoteSessionCreationSchema.shape.fast.unwrap(),
});
export type RemoteSessionCreated = z.infer<typeof remoteSessionCreatedSchema>;
