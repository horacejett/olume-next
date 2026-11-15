import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

const approvedManifests = new Map([
  ['41d5761874cfef318b15643c1cadaedf42b45d5dde4cb35eccefb748359775f9', '0.1.33'],
  ['2f502124ca4057353d3f8d6f2bbd309483b98c8068193d039bc19542cb564367', '0.1.35'],
]);
const operationsEntry = 'operations.mjs';
const operationsBundle = 'apps/account-service/src/operations-cli.mjs';
const modeKey = 'OLUME_GATEWAY_MODE';
const urlKey = 'OLUME_GATEWAY_URL';
const deploymentKey = 'OLUME_GATEWAY_DEPLOYMENT_ID';
const catalogKey = 'OLUME_MODEL_CATALOG_FILE';
const switchFields = new Set([modeKey, urlKey, deploymentKey, catalogKey]);
const domesticIssuer = 'https://c.olume.cn';
const domesticGateway = 'https://api.olume.cn';
const webCallbackKey = 'OLUME_ACCOUNT_WEB_CALLBACK_URL';
const webCallbackFields = new Set([webCallbackKey]);
const domesticWebCallback = 'https://h5.olume.cn/auth/callback';

function onlyChanges(before, after, allowed) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].every(key => allowed.has(key) || before[key] === after[key]);
}

function isDomesticBaseline(config) {
  return config.OLUME_ACCOUNT_REGION === 'cn' && config.OLUME_ACCOUNT_PUBLIC_URL === domesticIssuer &&
    (config.OLUME_ACCOUNT_HOST ?? '127.0.0.1') === '127.0.0.1' &&
    (config.OLUME_ACCOUNT_PORT ?? '8787') === '8787' &&
    path.isAbsolute(config.OLUME_ACCOUNT_DATA_DIR ?? '') && config.OLUME_ACCOUNT_MIGRATE_V1_FROM === undefined;
}

/** 检查已核验固定发布的国内灰度配置增量，原有账户状态由同一发布物的预检验证。 */
export function inspectGatewayTransition(before, after) {
  const from = before[modeKey];
  const to = after[modeKey];
  const transition = `${from}:${to}`;
  if (!['disabled:identity-only', 'identity-only:new-api', 'new-api:identity-only'].includes(transition))
    return 'UNSUPPORTED_TRANSITION';

  if (!onlyChanges(before, after, switchFields)) return 'BASELINE_CONFIGURATION_CHANGED';
  if (!isDomesticBaseline(after)) return 'DOMESTIC_BASELINE_REQUIRED';
  if (after[urlKey] !== domesticGateway || !after[deploymentKey])
    return 'DOMESTIC_GATEWAY_REQUIRED';
  if (from !== 'disabled' && (before[urlKey] !== after[urlKey] || before[deploymentKey] !== after[deploymentKey]))
    return 'GATEWAY_IDENTITY_CHANGED';
  if ((to === 'new-api' && !path.isAbsolute(after[catalogKey] ?? '')) ||
      (to === 'identity-only' && after[catalogKey] !== undefined))
    return 'MODEL_CATALOG_PHASE_MISMATCH';
  return null;
}

/** 正式 H5 回跳独立验收，可单独关闭。两份配置仅允许变更该回跳。 */
export function inspectH5Transition(before, after) {
  if (!onlyChanges(before, after, webCallbackFields)) return 'BASELINE_CONFIGURATION_CHANGED';
  if (!isDomesticBaseline(after)) return 'DOMESTIC_BASELINE_REQUIRED';
  const from = before[webCallbackKey] || undefined;
  const to = after[webCallbackKey] || undefined;
  if (!((from === undefined && to === domesticWebCallback) ||
      (from === domesticWebCallback && to === undefined))) return 'DOMESTIC_H5_CALLBACK_TRANSITION_REQUIRED';
  return null;
}

function readRegularFile(file, limit, privateFile = false) {
  if (!path.isAbsolute(file)) throw new Error('ABSOLUTE_PATH_REQUIRED');
  const info = lstatSync(file);
  if (!info.isFile() || info.size > limit || (privateFile && (info.mode & 0o137) !== 0))
    throw new Error('INVALID_FILE');
  return readFileSync(file);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function verifyOperations(release) {
  const manifest = readRegularFile(path.join(release, 'release.json'), 1024 * 1024);
  const version = approvedManifests.get(sha256(manifest));
  if (!version) throw new Error('UNAPPROVED_CLOUD_RELEASE');
  const { files } = JSON.parse(manifest.toString('utf8'));
  for (const file of [operationsEntry, operationsBundle]) {
    if (files[file] !== sha256(readRegularFile(path.join(release, file), 16 * 1024 * 1024)))
      throw new Error('CLOUD_OPERATIONS_CHANGED');
  }
  return version;
}

function runOriginalPreflight(release, config) {
  const result = spawnSync(process.execPath, [path.join(release, operationsEntry), 'preflight', config], {
    env: { LANG: 'C' },
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 65_536,
  });
  if (result.status !== 0) throw new Error('CLOUD_OFFLINE_PREFLIGHT_FAILED');
  const report = JSON.parse(result.stdout);
  if (report.status !== 'checked' || report.stateCheck !== 'checked' ||
      report.schemaVersion !== 5 || report.migrationRequired !== false)
    throw new Error('CLOUD_STATE_NOT_COMPATIBLE');
}

function main(args) {
  const h5 = args[0] === '--h5-callback';
  const [release, baselinePath, nextPath, ...rest] = h5 ? args.slice(1) : args;
  if (!release || !baselinePath || !nextPath || rest.length) throw new Error('USAGE');
  const before = parseEnv(readRegularFile(baselinePath, 65_536, true).toString('utf8'));
  const after = parseEnv(readRegularFile(nextPath, 65_536, true).toString('utf8'));
  const issue = h5 ? inspectH5Transition(before, after) : inspectGatewayTransition(before, after);
  if (issue) return { status: 'blocked', reason: issue };

  const version = verifyOperations(release);
  if (h5 && version !== '0.1.35')
    return { status: 'blocked', reason: 'DOMESTIC_H5_RELEASE_REQUIRED' };
  if (h5 && !lstatSync(path.join(after.OLUME_ACCOUNT_DATA_DIR, 'state.enc'), { throwIfNoEntry: false })?.isFile())
    return { status: 'blocked', reason: 'DOMESTIC_H5_STATE_COPY_REQUIRED' };
  if (!h5 && after[modeKey] === 'new-api') {
    const catalog = JSON.parse(readRegularFile(after[catalogKey], 65_536, true).toString('utf8'));
    const model = Array.isArray(catalog.models) && catalog.models.length === 1 && catalog.models[0];
    if (!model || model.id !== 'deepseek-v4-flash' || model.availability !== 'available')
      return { status: 'blocked', reason: 'DOMESTIC_PILOT_CATALOG_REQUIRED' };
    if (version === '0.1.35' && (model.perAgent?.pi?.wireProtocol !== 'openai-completions' ||
        !Array.isArray(model.agents) || model.agents.length !== 1 || model.agents[0] !== 'pi'))
      return { status: 'blocked', reason: 'DOMESTIC_PILOT_PI_PROTOCOL_REQUIRED' };
  }
  runOriginalPreflight(release, baselinePath);
  runOriginalPreflight(release, nextPath);
  if (h5) {
    return {
      status: 'checked', scope: 'offline-h5-callback-transition', region: 'cn', release: version,
      from: before[webCallbackKey] ? 'enabled' : 'disabled',
      to: after[webCallbackKey] ? 'enabled' : 'disabled', schemaVersion: 5,
    };
  }
  return {
    status: 'checked', scope: 'offline-gateway-transition', region: 'cn', release: version,
    from: before[modeKey], to: after[modeKey], schemaVersion: 5,
  };
}

const scriptPath = process.argv[1];
if (scriptPath && existsSync(scriptPath) && pathToFileURL(realpathSync(scriptPath)).href === import.meta.url) {
  try {
    const report = main(process.argv.slice(2));
    console.log(JSON.stringify(report));
    if (report.status === 'blocked') process.exitCode = 2;
  } catch {
    // 私有文件、运维子进程和解析器的原始错误不得进入终端或采集日志。
    console.log(JSON.stringify({ status: 'blocked', reason: 'CLOUD_CHECK_INPUT_OR_PREFLIGHT_FAILED' }));
    process.exitCode = 2;
  }
}
