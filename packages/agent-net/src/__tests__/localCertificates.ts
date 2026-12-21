/** 测试使用独立的临时签名密钥，不依赖中继服务、用户设备或持久化身份。 */
import { createPublicKey, generateKeyPairSync, randomUUID, sign, verify, type KeyObject } from 'node:crypto';
import {
  certificatePayload, certificatePolicyValid, CERT_LIFETIME_MS, type DeviceCertificate,
} from '@cindy/agent-net-protocol';

const publicKey = (key: KeyObject) => createPublicKey(key).export({ format: 'jwk' }).x!;

export function generateIdentity(deviceId: string) {
  const signingPrivateKey = generateKeyPairSync('ed25519').privateKey;
  const transportPrivateKey = generateKeyPairSync('x25519').privateKey;
  return { deviceId, signingPrivateKey, signingKey: publicKey(signingPrivateKey), transportKey: publicKey(transportPrivateKey) };
}

export function createPrivateNetwork(_name: string, identity: ReturnType<typeof generateIdentity>) {
  const root = generateKeyPairSync('ed25519').privateKey;
  const networkId = 'private:' + randomUUID();
  const ownerCertificate = issueCertificate(root, { networkId, subject: 'test-owner', identity, role: 'owner' });
  return { root, bootstrap: { networkId, rootPublicKey: publicKey(root), ownerCertificate } };
}

export function signature(key: KeyObject, text: string): string {
  return sign(null, Buffer.from(text), key).toString('base64url');
}

export function issueCertificate(root: KeyObject, input: {
  networkId: string; subject: string; identity: Pick<DeviceCertificate, 'deviceId' | 'signingKey' | 'transportKey'>;
  role: DeviceCertificate['role']; now?: number; lifetimeMs?: number;
}): DeviceCertificate {
  const issuedAt = input.now ?? Date.now();
  const { deviceId, signingKey, transportKey } = input.identity;
  const unsigned: Omit<DeviceCertificate, 'signature'> = {
    v: 2, networkId: input.networkId, subject: input.subject, deviceId, signingKey, transportKey,
    role: input.role, issuedAt, expiresAt: issuedAt + (input.lifetimeMs ?? CERT_LIFETIME_MS), serial: randomUUID(),
  };
  return { ...unsigned, signature: signature(root, certificatePayload(unsigned)) };
}

export function verifyCertificate(root: string, value: unknown, now = Date.now()): value is DeviceCertificate {
  if (!certificatePolicyValid(value, now)) return false;
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: root }, format: 'jwk' });
  return verify(null, Buffer.from(certificatePayload(value)), key, Buffer.from(value.signature, 'base64url'));
}
