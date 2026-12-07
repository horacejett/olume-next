import { TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID, type Region } from '../apps/account-service/src/contracts.ts';
import { readModelBridgeKey } from './model-bridge-key.ts';

export interface ModelWorkerDeployment {
  id: string;
  region: Region;
  origin: string;
}

/** 仅解析 worker 自身变量。部署 ID 只选择固定来源，不能由请求或授权回包指定 URL。 */
export function readModelGatewayConfig(env: NodeJS.ProcessEnv = process.env) {
  const rawOrigin = env.OLUME_MODEL_GATEWAY_PUBLIC_URL;
  const publicUrl = new URL(rawOrigin ?? '');
  if (publicUrl.protocol !== 'https:' || publicUrl.port ||
      (rawOrigin !== publicUrl.origin && rawOrigin !== publicUrl.origin + '/') ||
      !/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*olume\.(?:cn|ai)$/.test(publicUrl.hostname)) {
    throw new Error('模型服务公开地址必须为可信 OLUME HTTPS 根地址');
  }
  const cn = env.OLUME_MODEL_GATEWAY_CN_DEPLOYMENT_ID;
  if (!cn || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(cn) || cn === TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID) {
    throw new Error('国内模型部署 ID 必须与账户服务匹配');
  }
  const international = env.OLUME_MODEL_GATEWAY_ENABLE_INTERNATIONAL ?? '0';
  if (international !== '0' && international !== '1') throw new Error('国际模型开关必须为 0 或 1');
  const slot = env.OLUME_MODEL_GATEWAY_SLOT ?? 'primary';
  if (slot !== 'primary' && slot !== 'standby') throw new Error('模型服务槽位必须为 primary 或 standby');
  const deployments: ModelWorkerDeployment[] = [{ id: cn, region: 'cn', origin: 'https://api.olume.cn' }];
  if (international === '1') {
    deployments.push({ id: TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID, region: 'global', origin: 'https://api.olume.ai' });
  }
  return {
    publicUrl: publicUrl.origin,
    bridgeKey: readModelBridgeKey(env.OLUME_MODEL_AUTH_BRIDGE_KEY_FILE ?? ''),
    listenPort: slot === 'primary' ? 8790 : 8795,
    deployments,
  };
}
