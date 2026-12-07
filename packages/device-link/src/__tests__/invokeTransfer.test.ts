import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  INVOKE_TRANSFER_MAX_CHARS,
  INVOKE_TRANSFER_MIN_CHARS,
  InboundInvokeTransferOptions,
  InvokeResultCache,
  encodeInvokeResultTransfer,
  parseInvokeTransferOptions,
  type DeviceLinkTransferCodec,
} from '../invokeTransfer.js';

const codec: Required<DeviceLinkTransferCodec> = {
  gzipBase64: (text) => gzipSync(Buffer.from(text, 'utf8')).toString('base64'),
  gunzipBase64: (base64, maxChars) => gunzipSync(Buffer.from(base64, 'base64'), { maxOutputLength: maxChars }).toString('utf8'),
  contentTag: (text) => createHash('sha256').update(text).digest('base64url'),
};
const large = { rows: 'a'.repeat(INVOKE_TRANSFER_MIN_CHARS * 4) };

describe('invoke result transfer encoding', () => {
  it('accepts only the documented request options', () => {
    expect(parseInvokeTransferOptions(undefined)).toBeNull();
    expect(parseInvokeTransferOptions({ gzip: true })).toBeNull();
    expect(parseInvokeTransferOptions({ ifNoneMatch: '' })).toBeNull();
    expect(parseInvokeTransferOptions({ ifNoneMatch: 'x'.repeat(129) })).toBeNull();
    expect(parseInvokeTransferOptions({ gzip: 1, ifNoneMatch: 'tag', extra: 1 })).toEqual({ gzip: 1, ifNoneMatch: 'tag' });
  });

  it('leaves small results, errors and already-encoded results unchanged', () => {
    const small = { ok: true as const, result: { id: 1 } };
    expect(encodeInvokeResultTransfer({ gzip: 1 }, small, codec)).toBe(small);
    const failure = { ok: false as const, error: { code: 'IPC_ERROR' as const, message: 'x' } };
    expect(encodeInvokeResultTransfer({ gzip: 1 }, failure, codec)).toBe(failure);
    const encoded = { ok: true as const, result: null, transfer: { tag: 't', notModified: true as const } };
    expect(encodeInvokeResultTransfer({ gzip: 1 }, encoded, codec)).toBe(encoded);
  });

  it('keeps an incompressible result plain but still tags it', () => {
    let seed = 1;
    const noise = Array.from({ length: INVOKE_TRANSFER_MIN_CHARS * 2 }, () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return String.fromCharCode(33 + (seed % 90));
    }).join('');
    const payload = { ok: true as const, result: noise };
    const out = encodeInvokeResultTransfer({ gzip: 1 }, payload, codec);
    expect(out).toEqual({ ok: true, result: noise, transfer: { tag: expect.any(String) } });
  });

  it('host without gzip support only tags, and answers a matching tag with notModified', () => {
    const tagOnly = { contentTag: codec.contentTag };
    const first = encodeInvokeResultTransfer({ gzip: 1 }, { ok: true, result: large }, tagOnly);
    expect(first.ok && first.result).toEqual(large);
    const tag = first.ok ? first.transfer?.tag : undefined;
    expect(tag).toEqual(expect.any(String));
    expect(encodeInvokeResultTransfer({ ifNoneMatch: tag }, { ok: true, result: large }, tagOnly))
      .toEqual({ ok: true, result: null, transfer: { tag, notModified: true } });
  });

  // Regression: UTF-16 length understates Chinese wire bytes; an otherwise useful
  // gzip result was discarded. Unit tier, real encoder/decoder, bounded fixture.
  it('judges Chinese compression savings by UTF-8 bytes including base64 overhead', () => {
    let seed = 1;
    const text = Array.from({ length: 6000 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return String.fromCharCode(0x4e00 + ((seed >>> 16) % 1024));
    }).join('');
    const json = JSON.stringify(text);
    const base64 = codec.gzipBase64(json);
    expect(base64.length).toBeGreaterThan(json.length);
    expect(base64.length).toBeLessThan(Buffer.byteLength(json) * 0.9);
    const cache = new InvokeResultCache(codec);
    const request = cache.prepare('desktop', { channel: 'c', args: [] });
    const wire = encodeInvokeResultTransfer(request.payload.transfer!, { ok: true, result: text }, codec);
    expect(wire.ok && wire.transfer?.gzipBase64).toBe(base64);
    expect(request.decode(wire)).toEqual({ ok: true, result: text });
  });

  it('controller decodes against the snapshot fixed at request time', () => {
    const cache = new InvokeResultCache(codec);
    const request = { channel: 'maker:provider:list', args: [] };
    const first = cache.prepare('desktop', request);
    expect(first.payload).toEqual({ ...request, transfer: { gzip: 1 } });
    const encoded = encodeInvokeResultTransfer({ gzip: 1 }, { ok: true, result: large }, codec);
    expect(first.decode(encoded)).toEqual({ ok: true, result: large });

    const second = cache.prepare('desktop', request);
    const tag = second.payload.transfer?.ifNoneMatch;
    expect(tag).toEqual(expect.any(String));
    // Evicting everything after the request was sent must not lose the snapshot.
    cache.clear();
    expect(second.decode({ ok: true, result: null, transfer: { tag, notModified: true } }))
      .toEqual({ ok: true, result: large });
    // Another peer or other args never reuse this entry.
    expect(cache.prepare('laptop', request).payload.transfer?.ifNoneMatch).toBeUndefined();
  });

  it('turns an unexpected notModified into an error instead of returning stale data', () => {
    const cache = new InvokeResultCache(codec);
    const prepared = cache.prepare('desktop', { channel: 'c', args: [] });
    expect(prepared.decode({ ok: true, result: null, transfer: { tag: 'other', notModified: true } }))
      .toMatchObject({ ok: false, error: { code: 'IPC_ERROR' } });
  });

  // 测试价值
  // - 生产入口与可观察结果：InvokeResultCache.prepare/decode。缓存条数上限提升至 128 后，
  //   交错查询 40–128 条列表/元数据不再互相挤出 ifNoneMatch，超过 128 条淘汰最旧条目，
  //   同时 4 MiB 字符内存上限仍严格生效。
  // - Bug／规则依据：航班弱网下 32 条缓存被快速挤出导致反复全量重拉；engineering-conventions.md 缓存有界约束。
  // - 现有覆盖缺口：原测试仅插入 40 条校验 32 条上限，未验证 128 条保留、129 条 LRU 淘汰与 4 MiB 字符总上限。
  // - 最小失败输入：129 条 5 KiB 条目验证条数上限 + 5 条 1 MiB 条目验证字符总上限。
  // - tier：unit（纯内存编解码，<50ms）。
  it('bounds the controller cache at 128 entries while enforcing the 4 MiB char memory ceiling', () => {
    const cache = new InvokeResultCache(codec);
    const medium = { rows: 'a'.repeat(INVOKE_TRANSFER_MIN_CHARS + 512) };
    const encodedMedium = encodeInvokeResultTransfer({ gzip: 1 }, { ok: true, result: medium }, codec);
    for (let i = 0; i < 128; i += 1) {
      const prepared = cache.prepare('desktop', { channel: 'c', args: [i] });
      prepared.decode(encodedMedium);
    }
    // All 128 distinct metadata/list queries stay cached (previously evicted past 32).
    expect(cache.prepare('desktop', { channel: 'c', args: [0] }).payload.transfer?.ifNoneMatch).toEqual(expect.any(String));
    expect(cache.prepare('desktop', { channel: 'c', args: [39] }).payload.transfer?.ifNoneMatch).toEqual(expect.any(String));
    expect(cache.prepare('desktop', { channel: 'c', args: [127] }).payload.transfer?.ifNoneMatch).toEqual(expect.any(String));

    // 129th entry evicts the oldest entry (args: [0]).
    cache.prepare('desktop', { channel: 'c', args: [128] }).decode(encodedMedium);
    expect(cache.prepare('desktop', { channel: 'c', args: [0] }).payload.transfer?.ifNoneMatch).toBeUndefined();
    expect(cache.prepare('desktop', { channel: 'c', args: [1] }).payload.transfer?.ifNoneMatch).toEqual(expect.any(String));
    expect(cache.prepare('desktop', { channel: 'c', args: [128] }).payload.transfer?.ifNoneMatch).toEqual(expect.any(String));

    // Char ceiling (4 MiB) still bounds memory even when entry count << 128.
    const bigCache = new InvokeResultCache(codec);
    const oneMib = { rows: 'b'.repeat(1024 * 1024) };
    const encodedOneMib = encodeInvokeResultTransfer({ gzip: 1 }, { ok: true, result: oneMib }, codec);
    for (let i = 0; i < 5; i += 1) {
      bigCache.prepare('desktop', { channel: 'big', args: [i] }).decode(encodedOneMib);
    }
    expect(bigCache.prepare('desktop', { channel: 'big', args: [0] }).payload.transfer?.ifNoneMatch).toBeUndefined();
    expect(bigCache.prepare('desktop', { channel: 'big', args: [1] }).payload.transfer?.ifNoneMatch).toBeUndefined();
    expect(bigCache.prepare('desktop', { channel: 'big', args: [4] }).payload.transfer?.ifNoneMatch).toEqual(expect.any(String));
  });

  it('host keeps a bounded record of request options', () => {
    const inbound = new InboundInvokeTransferOptions();
    inbound.record('ios', 'old', { channel: 'c', args: [], transfer: { gzip: 1 } });
    inbound.record('ios', 'plain', { channel: 'c', args: [] });
    for (let i = 0; i < 512; i += 1) inbound.record('ios', `r-${i}`, { channel: 'c', args: [], transfer: { gzip: 1 } });
    expect(inbound.get('ios', 'old')).toBeUndefined();
    expect(inbound.get('ios', 'plain')).toBeUndefined();
    expect(inbound.get('ios', 'r-511')).toEqual({ gzip: 1 });
    expect(inbound.get('android', 'r-511')).toBeUndefined();
  });

  it('leaves results above the decode limit unencoded so the existing oversize path still applies', () => {
    const huge = { ok: true as const, result: 'a'.repeat(INVOKE_TRANSFER_MAX_CHARS + 1) };
    expect(encodeInvokeResultTransfer({ gzip: 1 }, huge, codec)).toBe(huge);
  });

  it('rejects a highly compressible result that expands past the limit instead of returning it', () => {
    const cache = new InvokeResultCache(codec);
    const prepared = cache.prepare('desktop', { channel: 'c', args: [] });
    const bomb = codec.gzipBase64(JSON.stringify('a'.repeat(INVOKE_TRANSFER_MAX_CHARS + 16)));
    expect(bomb.length).toBeLessThan(64 * 1024);
    expect(prepared.decode({ ok: true, result: null, transfer: { tag: 't', gzipBase64: bomb } }))
      .toMatchObject({ ok: false, error: { code: 'IPC_ERROR' } });
    expect(cache.prepare('desktop', { channel: 'c', args: [] }).payload.transfer?.ifNoneMatch).toBeUndefined();
  });
});
