import { createHash } from 'node:crypto';
import {
  encryptWechatContextToken as encrypt, decryptWechatContextToken as decrypt,
} from '../../../apps/desktop/src/main/im/wechat/contextCrypto.js';

// 同仓库现有的认证加密实现，构建时内联。每条连接独立绑定来源与凭据版本。
// 密钥来自宿主的私密通道，普通设置只保留密文；地址和凭据作为一整条记录授权。
interface VaultInput {
  source?: unknown;
  generation?: unknown;
  scope?: unknown;
  sealed?: unknown;
}

export function sourceVault(params: VaultInput | undefined, secret?: string) {
  const { source, generation, scope, sealed } = params ?? {};
  if (typeof source !== 'string' || !/^ks_[0-9a-f]{24}$/u.test(source) ||
      typeof generation !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(generation) ||
      !secret || !/^[0-9a-f]{64}$/u.test(secret)) return;
  const fingerprint = createHash('sha256').update(secret).digest('hex');
  if (scope !== undefined && scope !== fingerprint) return;
  const context = 'olume-knowledge-v1/' + source;
  return {
    source, generation,
    seal(raw: string) {
      const value = JSON.parse(raw);
      if (value?.source !== source || value.revision !== generation || value.version !== 2) return;
      const record = encrypt(raw, Buffer.from(secret, 'hex'), context, generation);
      return { sealed: JSON.stringify(record), scope: fingerprint };
    },
    open() {
      if (typeof sealed !== 'string' || !sealed.length || sealed.length > 17_000) return;
      return decrypt(JSON.parse(sealed), Buffer.from(secret, 'hex'), context, generation);
    },
  };
}
