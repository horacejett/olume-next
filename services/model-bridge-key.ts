import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';
import { validateModelGatewayEndpoint } from '../apps/account-service/src/model-gateway-endpoint.ts';

/** 认证和模型进程以各自身份读取独立的密钥副本。 */
export function readModelBridgeKey(filename: string): string {
  let fd: number | undefined;
  try {
    if (!path.isAbsolute(filename)) throw new Error();
    fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || (before.uid !== 0 && before.uid !== process.getuid?.()) ||
        (before.mode & 0o7777) !== 0o600 && (before.mode & 0o7777) !== 0o400 ||
        (before.size !== 43 && before.size !== 44)) throw new Error();
    const bytes = Buffer.alloc(45);
    const size = readSync(fd, bytes, 0, bytes.length, 0);
    const after = fstatSync(fd);
    if (size !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error();
    const value = bytes.subarray(0, size).toString('utf8').replace(/\n$/, '');
    if (!/^[A-Za-z0-9_-]{43}$/.test(value) || Buffer.from(value, 'base64url').length !== 32 ||
        Buffer.from(value, 'base64url').toString('base64url') !== value) throw new Error();
    return value;
  } catch {
    throw new Error('MODEL_BRIDGE_KEY_INVALID');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** 未配置时用旧宿主合同。显式配置损坏时继续启动账户，模型故障独立返回。 */
export function readConfiguredModelBridge(env: NodeJS.ProcessEnv = process.env):
  { key: string; endpoint?: string } | undefined | null {
  const filename = env.OLUME_MODEL_AUTH_BRIDGE_KEY_FILE;
  const endpoint = env.OLUME_MODEL_GATEWAY_ENDPOINT;
  if (filename === undefined && endpoint === undefined) return undefined;
  try {
    return {
      key: readModelBridgeKey(filename ?? ''),
      ...(endpoint === undefined ? {} : { endpoint: validateModelGatewayEndpoint(endpoint) }),
    };
  } catch {
    return null;
  }
}
