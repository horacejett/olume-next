// @ts-check
// 统一宿主的停机冷备份；不启动服务、不扫描配置、不删除已有目标或遗留锁。
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify, parseArgs, parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const execute = promisify(execFile);
const FORMAT = 'olume-cloud-cold-backup-v1';
const MANIFEST_AAD = Buffer.from(FORMAT + ':manifest');
const MAX_MANIFEST = 16 * 1024 * 1024;
const MAX_BYTES = 64 * 1024 ** 3;
const LOCKS = ['service.lock', 'companions/.writer.lock', 'companions/objects/.writer.lock', 'plugin-market/.writer.lock', 'skillhub/.writer.lock'];
const EXTERNAL_CONFIGS = [
  { env: 'OLUME_MODEL_CATALOG_FILE', name: 'model-catalog.json' },
  { env: 'OLUME_INTERNATIONAL_MODEL_CATALOG_FILE', name: 'international-model-catalog.json' },
  { env: 'OLUME_TURN_CONFIG_FILE', name: 'turn-issuer.json' },
  { env: 'OLUME_PUSH_CONFIG_FILE', name: 'push.json' },
  { env: 'OLUME_OAUTH_BROKER_CONFIG_FILE', name: 'oauth-broker.json' },
  { env: 'OLUME_SPEECH_CONFIG_FILE', name: 'speech.json' },
];
const LAYOUT = ['device-link', 'companions', 'companions/objects', 'companions/objects/bytes'];
const skillUuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const skillTransient = new RegExp(`^skillhub/(?:state\\.json\\.${skillUuid}\\.tmp|objects/${skillUuid}\\.tmp)$`);
const loginFlowTransient = new RegExp(`^account-login-flow(?:\\.retired-${skillUuid})?(?:/|$)`);
/** @param {string} name */
const transient = (name) => LOCKS.includes(name) || name === 'plugin-market/review.sock' ||
  (name.startsWith('plugin-market/') && name.endsWith('.tmp')) || name === 'skillhub/review.sock' ||
  skillTransient.test(name) || loginFlowTransient.test(name);
/** @typedef {{path: string, size: number, sha256: string}} Entry */
/** @typedef {{format: string, id: string, createdAt: string, release: {version: string, sourceCommit: string}, directories: string[], files: Entry[]}} Manifest */
/** @typedef {{path: string, file: string, stamp: string}} Source */
/** @typedef {{operation: string, status: 'ok', files: number, bytes: number, sessionsRevoked?: boolean}} Result */

/** @param {string} code @returns {never} */
function fail(code) { throw Object.assign(new Error(code), { code }); }
/** @param {unknown} value @param {string} code @returns {asserts value} */
function requireValue(value, code) { if (!value) fail(code); }
/** @param {unknown} value @returns {Record<string, unknown>} */
function record(value) {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), 'INVALID_MANIFEST');
  return /** @type {Record<string, unknown>} */ (value);
}
/** @param {string} parent @param {string} child */
function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}
/** @param {string} first @param {string} second */
function separate(first, second) { requireValue(!inside(first, second) && !inside(second, first), 'PATH_OVERLAP'); }
/** @param {string | undefined} value */
function absolute(value) {
  requireValue(value && path.isAbsolute(value) && !/[\r\n\0]/.test(value), 'ABSOLUTE_PATH_REQUIRED');
  return path.resolve(value);
}
/** @param {string | undefined} value */
async function existing(value) {
  const target = absolute(value);
  requireValue(!(await fs.lstat(target)).isSymbolicLink(), 'SYMLINK_REJECTED');
  return fs.realpath(target);
}
/** @param {string} target */
function outsideRepository(target) {
  const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
  if (path.basename(scriptDirectory) === 'scripts')
    requireValue(!inside(path.dirname(scriptDirectory), target), 'REPOSITORY_PATH_REJECTED');
}
/** @param {string | undefined} value */
async function newTarget(value) {
  const target = absolute(value);
  const parent = await fs.realpath(path.dirname(target));
  const result = path.join(parent, path.basename(target));
  outsideRepository(result);
  try { await fs.lstat(result); fail('TARGET_EXISTS'); }
  catch (error) { if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error; }
  return result;
}
/** @param {import('node:fs').Stats} stat */
function stamp(stat) { return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':'); }
/** @param {string} filename */
async function openSource(filename) {
  const before = await fs.lstat(filename);
  requireValue(before.isFile() && before.nlink === 1, 'REGULAR_UNLINKED_FILE_REQUIRED');
  const file = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    requireValue(stamp(await file.stat()) === stamp(before), 'SOURCE_CHANGED');
    return file;
  } catch (error) { await file.close(); throw error; }
}
/** @param {string} filename @param {number} maximum */
async function readSmall(filename, maximum) {
  const file = await openSource(filename);
  try {
    requireValue((await file.stat()).size <= maximum, 'FILE_TOO_LARGE');
    return await file.readFile();
  } finally { await file.close(); }
}
/** @param {string} filename @param {Uint8Array | string} bytes */
async function writePrivate(filename, bytes) {
  const file = await fs.open(filename, 'wx', 0o600);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
}
/** @param {string} directory */
async function syncDirectory(directory) {
  const file = await fs.open(directory, 'r');
  try { await file.sync(); } finally { await file.close(); }
}
/** @param {string} temporary @param {string} destination */
async function publishFile(temporary, destination) {
  // link 为同卷、不可覆盖发布；EXDEV/空间/权限错误不退回非原子覆盖。
  await fs.link(temporary, destination);
  await fs.unlink(temporary);
  await syncDirectory(path.dirname(destination));
}
/** @param {string} filename */
async function readKey(filename) {
  const stat = await fs.lstat(filename);
  requireValue((stat.mode & 0o177) === 0, 'BACKUP_KEY_PERMISSIONS');
  const value = (await readSmall(filename, 256)).toString('utf8').trim();
  requireValue(/^[a-f\d]{64}$/i.test(value), 'INVALID_BACKUP_KEY');
  return Buffer.from(value, 'hex');
}
/** @param {Buffer} bytes @param {Buffer} key @param {Buffer} aad */
function encryptBuffer(bytes, key, aad) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  return Buffer.concat([nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
}
/** @param {Buffer} bytes @param {Buffer} key @param {Buffer} aad */
function decryptBuffer(bytes, key, aad) {
  requireValue(bytes.length >= 28, 'INVALID_CIPHERTEXT');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  cipher.setAAD(aad); cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]);
}
/** @param {string} id @param {string} name */
const fileAad = (id, name) => Buffer.from(`${FORMAT}:${id}:${name}`);
/** @param {string} directory @param {number} index */
const payloadPath = (directory, index) => path.join(directory, 'files', String(index).padStart(6, '0') + '.enc');

/** @param {Source} source @param {string} destination @param {Buffer} key @param {string} id @returns {Promise<Entry>} */
async function encryptFile(source, destination, key, id) {
  const input = await openSource(source.file);
  const temporary = destination + '.partial-' + randomUUID();
  try {
    const before = await input.stat();
    requireValue(stamp(before) === source.stamp && before.size <= MAX_BYTES, 'SOURCE_CHANGED');
    const output = await fs.open(temporary, 'wx', 0o600);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(fileAad(id, source.path));
    const hash = createHash('sha256');
    try {
      await output.writeFile(nonce);
      for await (const chunk of input.createReadStream({ autoClose: false })) {
        hash.update(chunk); await output.writeFile(cipher.update(chunk));
      }
      await output.writeFile(cipher.final()); await output.writeFile(cipher.getAuthTag()); await output.sync();
    } finally { await output.close(); }
    requireValue(stamp(await input.stat()) === source.stamp, 'SOURCE_CHANGED');
    await publishFile(temporary, destination);
    return { path: source.path, size: before.size, sha256: hash.digest('hex') };
  } finally { await input.close(); }
}

/** @param {string} filename @param {Entry} entry @param {Buffer} key @param {string} id @param {string} [destination] */
async function decryptFile(filename, entry, key, id, destination) {
  const input = await openSource(filename);
  const temporary = destination ? destination + '.partial-' + randomUUID() : undefined;
  /** @type {import('node:fs/promises').FileHandle | undefined} */ let output;
  try {
    if (temporary) output = await fs.open(temporary, 'wx', 0o600);
    requireValue((await input.stat()).size === entry.size + 28, 'SIZE_MISMATCH');
    const nonce = Buffer.alloc(12); const tag = Buffer.alloc(16);
    await input.read(nonce, 0, 12, 0); await input.read(tag, 0, 16, entry.size + 12);
    const cipher = createDecipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(fileAad(id, entry.path)); cipher.setAuthTag(tag);
    const hash = createHash('sha256');
    if (entry.size) for await (const chunk of input.createReadStream({ start: 12, end: entry.size + 11, autoClose: false })) {
      const decoded = cipher.update(chunk); hash.update(decoded); await output?.writeFile(decoded);
    }
    const last = cipher.final(); hash.update(last); await output?.writeFile(last);
    requireValue(hash.digest('hex') === entry.sha256, 'DIGEST_MISMATCH');
    await output?.sync();
  } finally { await input.close(); await output?.close(); }
  if (temporary && destination) await publishFile(temporary, destination);
}

/** @param {string} value */
function safeRelative(value) {
  return value.length <= 1024 && !/[\\\0\r\n]/.test(value) && !path.posix.isAbsolute(value) &&
    path.posix.normalize(value) === value && value !== '.' && !value.startsWith('../');
}
/** @param {unknown} raw @returns {Manifest} */
function validateManifest(raw) {
  const value = record(raw);
  requireValue(value.format === FORMAT && typeof value.id === 'string' && /^[a-f\d-]{36}$/.test(value.id) &&
    typeof value.createdAt === 'string' && Number.isFinite(Date.parse(value.createdAt)), 'INVALID_MANIFEST');
  const release = record(value.release);
  requireValue(typeof release.version === 'string' && typeof release.sourceCommit === 'string', 'INVALID_MANIFEST');
  requireValue(Array.isArray(value.files) && value.files.length <= 100000 && Array.isArray(value.directories), 'INVALID_MANIFEST');
  const directories = /** @type {unknown[]} */ (value.directories);
  requireValue(directories.length <= 100000 && directories.every((name) => typeof name === 'string' &&
    safeRelative(name) && (name === 'config' || name === 'data' || name.startsWith('data/'))), 'INVALID_MANIFEST');
  const names = new Set(/** @type {string[]} */ (directories));
  requireValue(names.size === directories.length && names.has('config') && names.has('data'), 'INVALID_MANIFEST');
  for (const name of names) requireValue(
    (name === 'config' || name === 'data' || names.has(path.posix.dirname(name))) &&
    !transient(String(name).slice(5)), 'INVALID_MANIFEST');
  const directoryNames = new Set(names);
  let size = 0;
  for (const rawEntry of value.files) {
    const entry = record(rawEntry);
    requireValue(typeof entry.path === 'string' && safeRelative(entry.path) && !names.has(entry.path) &&
      (entry.path.startsWith('data/') || ['config/account.env', ...EXTERNAL_CONFIGS.map((file) => 'config/' + file.name)].includes(entry.path)) &&
      !transient(String(entry.path).slice(5)) &&
      Number.isSafeInteger(entry.size) && Number(entry.size) >= 0 &&
      typeof entry.sha256 === 'string' && /^[a-f\d]{64}$/.test(entry.sha256), 'INVALID_MANIFEST');
    requireValue(directoryNames.has(path.posix.dirname(entry.path)), 'INVALID_MANIFEST');
    names.add(entry.path); size += Number(entry.size);
  }
  requireValue(size <= MAX_BYTES && names.has('data/state.enc') && names.has('config/account.env') &&
    LAYOUT.every((name) => names.has('data/' + name)), 'INCOMPLETE_LAYOUT');
  return /** @type {Manifest} */ (raw);
}

/** @param {string} root @returns {Promise<{directories: string[], sources: Source[]}>} */
async function scanData(root) {
  /** @type {Source[]} */ const sources = [];
  const directories = ['data']; const device = (await fs.stat(root)).dev;
  /** @param {string} directory @param {string} relative */
  async function walk(directory, relative) {
    for (const name of (await fs.readdir(directory)).sort()) {
      const rel = relative ? relative + '/' + name : name;
      if (transient(rel)) continue;
      const file = path.join(directory, name); const stat = await fs.lstat(file);
      requireValue(stat.dev === device, 'CROSS_DEVICE_SOURCE');
      requireValue(!stat.isSymbolicLink() && safeRelative(rel), 'SYMLINK_OR_PATH_REJECTED');
      if (stat.isDirectory()) { directories.push('data/' + rel); await walk(file, rel); }
      else {
        requireValue(stat.isFile() && stat.nlink === 1, 'REGULAR_UNLINKED_FILE_REQUIRED');
        sources.push({ path: 'data/' + rel, file, stamp: stamp(stat) });
      }
      requireValue(sources.length + directories.length <= 100000, 'TOO_MANY_FILES');
    }
  }
  await walk(root, '');
  requireValue(sources.some((entry) => entry.path === 'data/state.enc') &&
    LAYOUT.every((name) => directories.includes('data/' + name)), 'INCOMPLETE_LAYOUT');
  return { directories, sources };
}

/** @param {string} root */
async function lockSource(root) {
  /** @type {string[]} */ const owned = [];
  try {
    for (const name of LOCKS) {
      const lock = path.join(root, name);
      // 兼容尚未使用市场的旧卷；存在目录时仍须取得真实独占锁。
      if (name === 'plugin-market/.writer.lock' || name === 'skillhub/.writer.lock') {
        try { await fs.lstat(path.dirname(lock)); }
        catch (error) { if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') continue; throw error; }
      }
      requireValue(await fs.realpath(path.dirname(lock)) === path.dirname(lock), 'SYMLINK_REJECTED');
      const file = await fs.open(lock, 'wx', 0o600);
      owned.push(lock);
      try { await file.writeFile(`${process.pid}\n`); await file.sync(); }
      finally { await file.close(); }
    }
    return async () => { for (const lock of owned.reverse()) await fs.unlink(lock); };
  } catch (error) { for (const lock of owned.reverse()) await fs.unlink(lock); throw error; }
}
/** @param {string} release */
async function checkRelease(release) {
  const manifest = record(JSON.parse((await readSmall(path.join(release, 'release.json'), MAX_MANIFEST)).toString()));
  const files = record(manifest.files);
  requireValue(manifest.name === 'olume-cloud' && manifest.nodeMajor === 22 &&
    typeof manifest.version === 'string' && typeof manifest.sourceCommit === 'string', 'INVALID_RELEASE');
  for (const name of ['operations.mjs', 'apps/account-service/src/operations-cli.mjs', 'apps/account-service/src/cloud-server.mjs', 'identity-keys.mjs', 'apps/account-service/src/identity-keys-cli.mjs']) {
    const bytes = await readSmall(path.join(release, name), 64 * 1024 * 1024);
    requireValue(createHash('sha256').update(bytes).digest('hex') === files[name], 'RELEASE_DIGEST_MISMATCH');
  }
  return { version: manifest.version, sourceCommit: manifest.sourceCommit };
}
/** @param {string} release @param {string[]} args @param {NodeJS.ProcessEnv} env */
async function accountOperation(release, args, env) {
  // 只传服务变量，不把备份配置中的 NODE_OPTIONS/动态库环境交给子进程。
  const childEnv = Object.fromEntries(Object.entries(env).filter(([key]) => key.startsWith('OLUME_')));
  const { stdout } = await execute(process.execPath, [path.join(release, 'operations.mjs'), ...args], {
    env: childEnv, timeout: 30000, maxBuffer: 65536,
  });
  const result = record(JSON.parse(stdout));
  requireValue(result.status === 'ok', 'ACCOUNT_VALIDATION_FAILED');
  if (args[0] === 'check') requireValue(result.schemaVersion === 5 && !result.migrationRequired, 'ACCOUNT_SCHEMA_UNSUPPORTED');
  return result;
}
/** @param {Buffer} bytes @param {string} data @param {Record<string, string>} configurationFiles */
function restoredEnvironment(bytes, data, configurationFiles) {
  const env = parseEnv(bytes.toString('utf8'));
  env.OLUME_ACCOUNT_DATA_DIR = data;
  for (const file of EXTERNAL_CONFIGS) if (env[file.env]) {
    requireValue(configurationFiles[file.env], 'EXTERNAL_CONFIG_MISSING');
    env[file.env] = configurationFiles[file.env];
  }
  return env;
}
/** @param {Manifest} manifest @param {string} backup @param {Buffer} key @param {string} entryName @param {number} [maximum] */
async function smallEntry(manifest, backup, key, entryName, maximum = 65536) {
  const index = manifest.files.findIndex((entry) => entry.path === entryName);
  requireValue(index >= 0 && manifest.files[index].size <= maximum, 'CONFIG_ENTRY_MISSING');
  return decryptBuffer(await readSmall(payloadPath(backup, index), maximum + 28), key, fileAad(manifest.id, entryName));
}

/** @param {string} backup @param {Buffer} key @param {boolean} [complete] */
async function verifyBackup(backup, key, complete = true) {
  if (complete) requireValue((await readSmall(path.join(backup, 'COMPLETE'), 256)).toString() === FORMAT + '\n', 'INCOMPLETE_BACKUP');
  const manifest = validateManifest(JSON.parse(decryptBuffer(
    await readSmall(path.join(backup, 'manifest.enc'), MAX_MANIFEST + 28), key, MANIFEST_AAD,
  ).toString('utf8')));
  const allowed = ['files', 'manifest.enc', ...(complete ? ['COMPLETE'] : ['INCOMPLETE'])].sort();
  requireValue(JSON.stringify((await fs.readdir(backup)).sort()) === JSON.stringify(allowed), 'UNEXPECTED_BACKUP_CONTENT');
  requireValue((await fs.lstat(path.join(backup, 'files'))).isDirectory(), 'INVALID_BACKUP_LAYOUT');
  const expected = manifest.files.map((_, index) => path.basename(payloadPath(backup, index))).sort();
  requireValue(JSON.stringify((await fs.readdir(path.join(backup, 'files'))).sort()) === JSON.stringify(expected), 'PAYLOAD_SET_MISMATCH');
  for (const [index, entry] of manifest.files.entries()) await decryptFile(payloadPath(backup, index), entry, key, manifest.id);
  const env = parseEnv((await smallEntry(manifest, backup, key, 'config/account.env')).toString());
  for (const file of EXTERNAL_CONFIGS) {
    requireValue(env[file.env] !== '', 'EXTERNAL_CONFIG_EMPTY');
    const present = manifest.files.some((entry) => entry.path === 'config/' + file.name);
    requireValue(Boolean(env[file.env]) === present, 'EXTERNAL_CONFIG_MISSING');
  }
  if (env.OLUME_OAUTH_BROKER_CONFIG_FILE) {
    requireValue(env.OLUME_ACCOUNT_REGION === 'cn' || env.OLUME_ACCOUNT_REGION === 'global', 'INVALID_OAUTH_REGION');
    requireValue(typeof env.OLUME_ACCOUNT_PUBLIC_URL === 'string', 'INVALID_OAUTH_AUTHORITY');
    const { parseOAuthConfiguration } = await import('../services/oauth-broker/config.ts');
    parseOAuthConfiguration(JSON.parse((await smallEntry(manifest, backup, key, 'config/oauth-broker.json')).toString()),
      { region: env.OLUME_ACCOUNT_REGION, authority: env.OLUME_ACCOUNT_PUBLIC_URL });
  }
  if (env.OLUME_SPEECH_CONFIG_FILE) {
    requireValue(env.OLUME_ACCOUNT_REGION === 'cn' || env.OLUME_ACCOUNT_REGION === 'global', 'INVALID_SPEECH_REGION');
    requireValue(typeof env.OLUME_ACCOUNT_PUBLIC_URL === 'string', 'INVALID_SPEECH_AUTHORITY');
    const { parseSpeechConfiguration } = await import('../services/speech-configuration.ts');
    parseSpeechConfiguration(JSON.parse((await smallEntry(manifest, backup, key, 'config/speech.json')).toString()),
      { region: env.OLUME_ACCOUNT_REGION, authority: env.OLUME_ACCOUNT_PUBLIC_URL });
  }
  await checkObjectBytes(manifest, backup, key);
  await checkCompanionDatabase(manifest, backup, key);
  await checkMarketBytes(manifest, backup, key, env);
  await checkSkillHubBytes(manifest, backup, key, env);
  return manifest;
}

/** @param {Manifest} manifest @param {string} backup @param {Buffer} key @param {NodeJS.ProcessEnv} env */
async function checkSkillHubBytes(manifest, backup, key, env) {
  const prefix = 'data/skillhub/';
  const paths = manifest.files.filter(entry => entry.path.startsWith(prefix)).map(entry => entry.path.slice(prefix.length));
  if (!paths.includes('state.json')) {
    requireValue(paths.length === 0, 'SKILLHUB_STATE_MISSING');
    return;
  }
  requireValue(env.OLUME_ACCOUNT_REGION === 'cn' || env.OLUME_ACCOUNT_REGION === 'global', 'INVALID_SKILLHUB_REGION');
  requireValue(typeof env.OLUME_ACCOUNT_PUBLIC_URL === 'string', 'INVALID_SKILLHUB_AUTHORITY');
  const { serviceUrl } = await import('../apps/account-service/src/config.ts');
  const { validateSkillHubBackupInventory, validateSkillHubBackup } = await import('../services/skillhub-cloud/backup.ts');
  const identity = { authority: serviceUrl(env.OLUME_ACCOUNT_PUBLIC_URL, 'OLUME_ACCOUNT_PUBLIC_URL'), region: env.OLUME_ACCOUNT_REGION };
  const snapshot = JSON.parse((await smallEntry(manifest, backup, key, prefix + 'state.json', 64 * 1024 ** 2)).toString());
  validateSkillHubBackupInventory(snapshot, identity, paths);
  const files = new Set(paths);
  // 清单和各文件已解密认证；进一步逐包重验 ZIP、CRC、展开限额与 folderHash，不信任自报包摘要。
  await validateSkillHubBackup(snapshot, identity, async id => {
    const name = `objects/${id}.zip`;
    return files.has(name) ? smallEntry(manifest, backup, key, prefix + name, 200 * 1024 ** 2) : null;
  });
}

/** @param {Manifest} manifest @param {string} backup @param {Buffer} key @param {NodeJS.ProcessEnv} env */
async function checkMarketBytes(manifest, backup, key, env) {
  const statePath = 'data/plugin-market/state.json';
  if (!manifest.files.some((entry) => entry.path === statePath)) {
    requireValue(!manifest.files.some((entry) => entry.path.startsWith('data/plugin-market/')), 'MARKET_STATE_MISSING');
    return;
  }
  requireValue(env.OLUME_ACCOUNT_REGION === 'cn' || env.OLUME_ACCOUNT_REGION === 'global', 'INVALID_MARKET_REGION');
  requireValue(typeof env.OLUME_ACCOUNT_PUBLIC_URL === 'string', 'INVALID_MARKET_AUTHORITY');
  const snapshot = JSON.parse((await smallEntry(manifest, backup, key, statePath, 64 * 1024 * 1024)).toString());
  // 发布构建将此模块一并打包；测试由Vitest加载源码，不在服务器解释TS。
  const { validatePluginMarketBackupEntries } = await import('../services/plugin-market/backup.ts');
  const { serviceUrl } = await import('../apps/account-service/src/config.ts');
  // 与正式宿主共用规范化；尾斜杠、主机大小写及缺省端口不能改变同一issuer。
  const authority = serviceUrl(env.OLUME_ACCOUNT_PUBLIC_URL, 'OLUME_ACCOUNT_PUBLIC_URL');
  const files = new Map(manifest.files.map(entry => [entry.path, entry]));
  validatePluginMarketBackupEntries(snapshot, { authority, region: env.OLUME_ACCOUNT_REGION }, (operationId, kind) => {
    const objectPrefix = `data/plugin-market/objects/${operationId}`;
    const entry = kind === 'package'
      ? files.get(`${objectPrefix}.olume`) ?? files.get(`${objectPrefix}.cindy`)
      : files.get(`${objectPrefix}.icon`);
    // verifyBackup已经逐文件解密认证并计算实际摘要，不信任未经验证的manifest值。
    return entry ? { sizeBytes: entry.size, sha256: entry.sha256 } : null;
  });
}

/** @param {Manifest} manifest @param {string} backup @param {Buffer} key */
async function checkObjectBytes(manifest, backup, key) {
  const statePath = 'data/companions/objects/state.json';
  const sqlite = 'data/companions/objects/state.sqlite';
  const indexed = await readCompanionDatabase(manifest, backup, key, sqlite, async (directory) => {
    const { readObjectMetadataSnapshot } = await import('../services/companion-cloud/object-store.ts');
    return readObjectMetadataSnapshot(directory);
  });
  if (indexed === undefined && !manifest.files.some((entry) => entry.path === statePath)) return;
  const state = record(indexed ?? JSON.parse((await smallEntry(manifest, backup, key, statePath, 64 * 1024 ** 2)).toString()));
  requireValue(state.version === 1 && Array.isArray(state.objects), 'OBJECT_SCHEMA_UNSUPPORTED');
  const files = new Map(manifest.files.map((entry) => [entry.path, entry]));
  for (const raw of state.objects) {
    const object = record(raw);
    requireValue(typeof object.id === 'string' && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(object.id) &&
      ['pending', 'uploaded', 'sealed'].includes(String(object.status)), 'INVALID_OBJECT_RECORD');
    if (object.status === 'pending') continue;
    const file = files.get('data/companions/objects/bytes/' + object.id);
    requireValue(file && file.size === object.size && file.sha256 === object.digest, 'OBJECT_BYTES_MISMATCH');
  }
}

/** @template T @param {Manifest} manifest @param {string} backup @param {Buffer} key
 * @param {string} name @param {(directory: string) => Promise<T>} read */
async function readCompanionDatabase(manifest, backup, key, name, read) {
  requireValue(!manifest.files.some((entry) => entry.path.startsWith(name + '-') ||
    entry.path.startsWith(name + '.') && entry.path.endsWith('.tmp')), 'BOT_DATABASE_NOT_COLD');
  const index = manifest.files.findIndex((entry) => entry.path === name);
  if (index < 0) return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-bot-backup-'));
  try {
    await decryptFile(payloadPath(backup, index), manifest.files[index], key, manifest.id, path.join(directory, 'state.sqlite'));
    return await read(await fs.realpath(directory));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/** @param {Manifest} manifest @param {string} backup @param {Buffer} key */
async function checkCompanionDatabase(manifest, backup, key) {
  const model = 'data/companions/state.sqlite';
  const objects = 'data/companions/objects/state.sqlite';
  requireValue(!manifest.directories.some((directory) => directory.startsWith('data/companions/.sqlite-import-')),
    'BOT_DATABASE_NOT_COLD');
  requireValue(manifest.files.some((entry) => entry.path === model) ===
    manifest.files.some((entry) => entry.path === objects), 'BOT_DATABASE_LAYOUT_INCOMPLETE');
  await readCompanionDatabase(manifest, backup, key, model, async (directory) => {
    const { migrateBotStorage } = await import('../services/companion-cloud/storage-migration.ts');
    migrateBotStorage('check', directory);
  });
}

/** @param {string} release @param {string} backup @param {Manifest} manifest @param {Buffer} key @param {string} root @param {boolean} revoke */
async function validateAccount(release, backup, manifest, key, root, revoke) {
  const validation = path.join(root, '.validation-' + randomUUID());
  await fs.mkdir(validation, { mode: 0o700 });
  try {
    const config = await smallEntry(manifest, backup, key, 'config/account.env');
    const state = manifest.files.findIndex((entry) => entry.path === 'data/state.enc');
    const snapshot = path.join(validation, 'snapshot.enc');
    await decryptFile(payloadPath(backup, state), manifest.files[state], key, manifest.id, snapshot);
    const data = path.join(validation, 'data'); await fs.mkdir(data, { mode: 0o700 });
    /** @type {Record<string, string>} */ const configurationFiles = {};
    for (const file of EXTERNAL_CONFIGS) {
      const index = manifest.files.findIndex((entry) => entry.path === 'config/' + file.name);
      if (index < 0) continue;
      const destination = path.join(validation, file.name);
      await decryptFile(payloadPath(backup, index), manifest.files[index], key, manifest.id, destination);
      configurationFiles[file.env] = destination;
    }
    const env = restoredEnvironment(config, data, configurationFiles);
    if (revoke) {
      const result = await accountOperation(release, ['restore', snapshot], env);
      requireValue(result.sessionsRevoked === true, 'REVOCATION_FAILED');
    } else await fs.copyFile(snapshot, path.join(data, 'state.enc'), constants.COPYFILE_EXCL);
    await accountOperation(release, ['check'], env);
    // 在隔离副本验证keyring，源目录仍被全冷备锁保护，不让CLI争抢同一实例锁。
    const keyNames = ['identity-card-keys.enc', 'identity-card-keys.required'];
    const keyIndexes = keyNames.map(name => manifest.files.findIndex(entry => entry.path === 'data/' + name));
    if (keyIndexes.some(index => index >= 0)) {
      requireValue(keyIndexes.every(index => index >= 0), 'IDENTITY_KEYS_INCOMPLETE');
      for (const [position, index] of keyIndexes.entries())
        await decryptFile(payloadPath(backup, index), manifest.files[index], key, manifest.id, path.join(data, keyNames[position]));
      const validationConfig = path.join(validation, 'identity.env');
      await writePrivate(validationConfig, Object.entries(env).map(([name, value]) => name + '=' + JSON.stringify(value)).join('\n'));
      const { stdout } = await execute(process.execPath, [path.join(release, 'identity-keys.mjs'), 'check', validationConfig], {
        env: {}, timeout: 30000, maxBuffer: 65536,
      });
      requireValue(record(JSON.parse(stdout)).status === 'ready', 'IDENTITY_KEYS_INVALID');
    }
    if (revoke) await fs.rename(path.join(data, 'state.enc'), path.join(root, 'data/state.enc'));
  } finally { await fs.rm(validation, { recursive: true, force: true }); }
}

/** @param {string[]} args @returns {Promise<Result>} */
export async function runFullBackup(args) {
  requireValue(process.platform !== 'win32', 'UNSUPPORTED_PLATFORM');
  const { positionals, values, tokens } = parseArgs({ args, tokens: true, allowPositionals: true, strict: true, options: {
    release: { type: 'string' }, config: { type: 'string' }, 'key-file': { type: 'string' },
    output: { type: 'string' }, backup: { type: 'string' }, target: { type: 'string' }, 'snapshot-data': { type: 'string' },
  } });
  const options = tokens.filter((token) => token.kind === 'option');
  requireValue(new Set(options.map((token) => token.name)).size === options.length, 'DUPLICATE_ARGUMENT');
  const operation = positionals[0];
  requireValue(positionals.length === 1 && ['create', 'verify', 'restore'].includes(operation), 'INVALID_ARGUMENTS');
  const expected = operation === 'create' ? ['release', 'config', 'key-file', 'output'] :
    operation === 'restore' ? ['release', 'backup', 'key-file', 'target'] : ['backup', 'key-file'];
  if (operation === 'create' && values['snapshot-data'] !== undefined) expected.push('snapshot-data');
  requireValue(Object.keys(values).length === expected.length && expected.every((key) => Object.hasOwn(values, key)), 'INVALID_ARGUMENTS');
  const keyFile = await existing(values['key-file']); const key = await readKey(keyFile);
  const release = values.release ? await existing(values.release) : undefined;
  const releaseInfo = release ? await checkRelease(release) : undefined;
  if (operation === 'create') {
    requireValue(release && releaseInfo, 'INVALID_RELEASE');
    const configFile = await existing(values.config); const configBytes = await readSmall(configFile, 65536);
    requireValue(((await fs.stat(configFile)).mode & 0o137) === 0, 'CONFIG_PERMISSIONS');
    const env = parseEnv(configBytes.toString('utf8'));
    for (const file of EXTERNAL_CONFIGS) requireValue(env[file.env] !== '', 'EXTERNAL_CONFIG_EMPTY');
    const configuredData = await existing(env.OLUME_ACCOUNT_DATA_DIR);
    const data = values['snapshot-data'] === undefined ? configuredData : await existing(values['snapshot-data']);
    if (values['snapshot-data'] !== undefined) separate(configuredData, data);
    const output = await newTarget(values.output);
    outsideRepository(data);
    separate(data, output); separate(release, output); separate(data, release);
    requireValue(!inside(data, configFile) && !inside(data, keyFile) && !inside(output, keyFile), 'SECRET_PATH_OVERLAP');
    requireValue(![env.OLUME_ACCOUNT_SIGNING_KEY, env.OLUME_ACCOUNT_STORAGE_KEY].some((value) =>
      value && /^[a-f\d]{64}$/i.test(value) && key.equals(Buffer.from(value, 'hex'))), 'BACKUP_KEY_REUSED');
    const unlock = await lockSource(data);
    try {
      const initial = await scanData(data);
      const sources = [...initial.sources, { path: 'config/account.env', file: configFile, stamp: stamp(await fs.stat(configFile)) }];
      for (const file of EXTERNAL_CONFIGS) if (env[file.env]) {
        const filename = await existing(env[file.env]);
        requireValue(filename !== keyFile, 'SECRET_PATH_OVERLAP');
        const stat = await fs.stat(filename);
        requireValue((stat.mode & 0o137) === 0, 'CONFIG_PERMISSIONS');
        sources.push({ path: 'config/' + file.name, file: filename, stamp: stamp(stat) });
      }
      sources.sort((a, b) => a.path.localeCompare(b.path));
      await fs.mkdir(output, { mode: 0o700 }); await writePrivate(path.join(output, 'INCOMPLETE'), FORMAT + '\n');
      await fs.mkdir(path.join(output, 'files'), { mode: 0o700 });
      /** @type {Manifest} */ const manifest = { format: FORMAT, id: randomUUID(), createdAt: new Date().toISOString(),
        release: releaseInfo, directories: ['config', ...initial.directories], files: [] };
      for (const [index, source] of sources.entries()) manifest.files.push(await encryptFile(source, payloadPath(output, index), key, manifest.id));
      validateManifest(manifest);
      requireValue(manifest.files.find((entry) => entry.path === 'config/account.env')?.sha256 ===
        createHash('sha256').update(configBytes).digest('hex'), 'SOURCE_CHANGED');
      requireValue(JSON.stringify(await scanData(data)) === JSON.stringify(initial), 'SOURCE_CHANGED');
      for (const source of sources) requireValue(stamp(await fs.lstat(source.file)) === source.stamp, 'SOURCE_CHANGED');
      const encoded = Buffer.from(JSON.stringify(manifest)); requireValue(encoded.length <= MAX_MANIFEST, 'MANIFEST_TOO_LARGE');
      await writePrivate(path.join(output, 'manifest.enc'), encryptBuffer(encoded, key, MANIFEST_AAD));
      await verifyBackup(output, key, false); await validateAccount(release, output, manifest, key, output, false);
      await syncDirectory(path.dirname(output));
      await writePrivate(path.join(output, 'COMPLETE'), FORMAT + '\n'); await fs.unlink(path.join(output, 'INCOMPLETE'));
      await syncDirectory(output);
      return { operation, status: 'ok', files: manifest.files.length, bytes: manifest.files.reduce((sum, entry) => sum + entry.size, 0) };
    } finally { await unlock(); }
  }
  const backup = await existing(values.backup); requireValue(!inside(backup, keyFile), 'SECRET_PATH_OVERLAP');
  const manifest = await verifyBackup(backup, key);
  const result = { operation, status: /** @type {'ok'} */ ('ok'), files: manifest.files.length, bytes: manifest.files.reduce((sum, entry) => sum + entry.size, 0) };
  if (operation === 'verify') return result;
  requireValue(release && releaseInfo, 'INVALID_RELEASE');
  requireValue(releaseInfo.version === manifest.release.version && releaseInfo.sourceCommit === manifest.release.sourceCommit, 'RESTORE_RELEASE_MISMATCH');
  const target = await newTarget(values.target); separate(backup, target); separate(release, target);
  requireValue(!inside(target, keyFile), 'SECRET_PATH_OVERLAP');
  await fs.mkdir(target, { mode: 0o700 }); await writePrivate(path.join(target, 'RESTORE_INCOMPLETE'), FORMAT + '\n');
  try {
    for (const directory of [...manifest.directories].sort((a, b) => a.split('/').length - b.split('/').length))
      await fs.mkdir(path.join(target, directory), { mode: 0o700 });
    await writePrivate(path.join(target, 'data/service.lock'), `${process.pid}\n`);
    for (const [index, entry] of manifest.files.entries()) if (entry.path !== 'config/account.env')
      await decryptFile(payloadPath(backup, index), entry, key, manifest.id, path.join(target, entry.path));
    await validateAccount(release, backup, manifest, key, target, true);
    const original = await smallEntry(manifest, backup, key, 'config/account.env');
    const configurationFiles = Object.fromEntries(EXTERNAL_CONFIGS.filter((file) =>
      manifest.files.some((entry) => entry.path === 'config/' + file.name))
      .map((file) => [file.env, path.join(target, 'config', file.name)]));
    const env = restoredEnvironment(original, path.join(target, 'data'), configurationFiles);
    const relocated = ['OLUME_ACCOUNT_DATA_DIR', ...EXTERNAL_CONFIGS.filter((file) => env[file.env]).map((file) => file.env)];
    const patch = relocated.map((name) => `${name}=${JSON.stringify(env[name])}`).join('\n');
    const restored = original.toString('utf8') + '\n# 冷恢复仅重定位数据与显式配置文件；保留区域和身份密钥。\n' + patch + '\n';
    const parsed = parseEnv(restored);
    requireValue(Object.keys(env).length === Object.keys(parsed).length && Object.entries(env).every(([key, value]) => parsed[key] === value), 'CONFIG_RELOCATION_FAILED');
    await writePrivate(path.join(target, 'config/account.env'), restored);
    for (const directory of [...manifest.directories].reverse()) await syncDirectory(path.join(target, directory));
    await syncDirectory(path.dirname(target));
    await writePrivate(path.join(target, 'RESTORED'), FORMAT + '\n');
    await fs.unlink(path.join(target, 'RESTORE_INCOMPLETE')); await fs.unlink(path.join(target, 'data/service.lock'));
    await syncDirectory(path.join(target, 'data')); await syncDirectory(target);
    return { ...result, sessionsRevoked: true };
  } catch (error) {
    // 只补本次新建候选的屏障；已有目标始终在 mkdir 前拒绝。
    for (const marker of ['RESTORE_INCOMPLETE', 'data/service.lock']) {
      try { await writePrivate(path.join(target, marker), FORMAT + '\n'); }
      catch (barrierError) {
        if (/** @type {NodeJS.ErrnoException} */ (barrierError).code !== 'EEXIST') throw barrierError;
      }
    }
    throw error;
  }
}

// Node 会规范化模块路径；临时目录（如 macOS /var）或命令软链接也应执行入口。
if (process.argv[1] && await fs.realpath(process.argv[1]).catch(() => undefined) === fileURLToPath(import.meta.url)) {
  try { console.info(JSON.stringify(await runFullBackup(process.argv.slice(2)))); }
  catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    console.error(`云服务冷备份操作失败${code && /^[A-Z_0-9]+$/.test(code) ? `（${code}）` : ''}；原目录不自动清理，新候选可能未完成。`);
    process.exitCode = 1;
  }
}
