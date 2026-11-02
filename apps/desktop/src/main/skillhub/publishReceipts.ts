import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile';
import { withCrossProcessLock, type LockStatus } from '../device-link/crossProcessLock';

const MAX_RECEIPTS = 32;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_STORE_BYTES = 9 * 1024 * 1024;
const text = z.string().max(MAX_BODY_BYTES);
const commitSchema = z
  .object({
    ossKey: z.string().min(1).max(4096),
    slug: z.string().min(1).max(128),
    version: z.string().min(1).max(128),
    changelog: text.optional(),
    displayName: text.optional(),
    summary: text.optional(),
    description: text.optional(),
    tags: z.array(text).max(100).optional(),
    visibility: z.enum(['public', 'private', 'shared']).optional(),
    deptTeamSlug: text.optional(),
    teamSlug: text.optional(),
    visibleSlugs: z.array(text).max(100).optional(),
  })
  .strict();
const receiptSchema = z
  .object({
    scope: z.string().regex(/^[a-f0-9]{64}$/),
    createdAt: z.number().int().nonnegative(),
    sourcePath: z.string().max(4096),
    folderHash: z.string().max(128),
    zipHash: z.string().max(128),
    body: commitSchema,
  })
  .strict();
const storeSchema = z
  .object({ version: z.literal(1), receipts: z.array(receiptSchema).max(MAX_RECEIPTS) })
  .strict();
export type PublishReceipt = z.infer<typeof receiptSchema>;

/** 仅保存原操作；不是凭证、文件写入授权或新的发布队列。 */
export class PublishReceipts {
  private readonly scope: string;
  constructor(
    private readonly file: string,
    ownerId: string,
    authorId: string,
    endpoint: string,
  ) {
    this.scope = crypto
      .createHash('sha256')
      .update(JSON.stringify([ownerId, authorId, endpoint]))
      .digest('hex');
  }

  async exclusively<T>(run: (status: LockStatus) => Promise<T>): Promise<T> {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    return withCrossProcessLock(`${this.file}.lock`, { label: 'skillhub:publish', waitMs: 0 }, run);
  }

  private read(): PublishReceipt[] {
    // 原子写工具可能从备份恢复；主文件和备份都先限制大小，损坏不能按空数据处理。
    for (const file of [this.file, `${this.file}.bak`]) {
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > MAX_STORE_BYTES) throw new Error('发布恢复记录不可读');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    const raw = readAtomicFileSync(this.file);
    if (raw === null) return [];
    const records = storeSchema.parse(JSON.parse(raw)).receipts;
    const keys = records.map((record) => JSON.stringify([record.scope, record.body.slug]));
    if (new Set(keys).size !== keys.length) throw new Error('发布恢复记录重复');
    return records;
  }

  private save(receipts: PublishReceipt[]): void {
    const data = JSON.stringify(storeSchema.parse({ version: 1, receipts }));
    if (Buffer.byteLength(data) > MAX_STORE_BYTES) throw new Error('发布恢复记录已满');
    atomicWriteFileSync(this.file, data);
  }

  pending(slug: string): PublishReceipt | undefined {
    return this.read().find((record) => record.scope === this.scope && record.body.slug === slug);
  }

  prepare(
    body: Record<string, unknown>,
    sourcePath: string,
    folderHash: string,
    zipHash: string,
  ): void {
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY_BYTES)
      throw new Error('发布恢复记录过大');
    const records = this.read();
    const receipt = receiptSchema.parse({
      scope: this.scope,
      createdAt: Date.now(),
      sourcePath,
      folderHash,
      zipHash,
      body,
    });
    if (
      records.some(
        (record) => record.scope === this.scope && record.body.slug === receipt.body.slug,
      )
    )
      throw new Error('已有待确认发布');
    this.save([...records, receipt]);
  }

  clear(slug: string): void {
    // 写空集合而非删除文件，避免异常清理后旧 .bak 重新成为有效回执。
    this.save(
      this.read().filter((record) => record.scope !== this.scope || record.body.slug !== slug),
    );
  }
}
