import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  appRoot: '', ownerRoot: '', ownerCurrent: true,
  upload: vi.fn(), snapshot: vi.fn(),
}));
vi.mock('electron', () => ({ app: { getPath: () => state.appRoot } }));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ mode: 'cloud', dataOwnerId: 'test-owner' }),
  ownerScopedUserDataPath: () => state.ownerRoot,
}));
vi.mock('../broadcast-tap.js', () => ({
  captureDataOwnerBroadcastScope: () => ({}),
  isDataOwnerBroadcastScopeCurrent: () => state.ownerCurrent,
}));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: state.snapshot }));
vi.mock('../../filePathPolicy.js', () => ({
  getSensitiveMediaBlocklist: () => [], isPathAllowedAgainst: () => true,
}));
vi.mock('../mediaTransfer.js', () => ({ uploadBuffer: state.upload }));

import { assertBotHistoryFileAvailable, fetchBotHistoryFile } from '../botHistoryAudio';

let db: Database.Database;
let workspace: string;
let source: string;
let href: string;
const wave = Buffer.alloc(46);
wave.write('RIFF', 0);
wave.writeUInt32LE(38, 4);
wave.write('WAVEfmt ', 8);
wave.writeUInt32LE(16, 16);
wave.writeUInt16LE(1, 20);
wave.writeUInt16LE(1, 22);
wave.writeUInt32LE(8000, 24);
wave.writeUInt32LE(16000, 28);
wave.writeUInt16LE(2, 32);
wave.writeUInt16LE(16, 34);
wave.write('data', 36);
wave.writeUInt32LE(2, 40);

function input(audioLink = href, messageId = 'message-a') {
  return { url: 'olume-bot-audio://history?' + new URLSearchParams({ sessionId: 'session-a', messageId, href: audioLink }) };
}

const assertDevice = vi.fn();
beforeEach(async () => {
  assertDevice.mockReset();
  state.ownerCurrent = true;
  state.appRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-bot-audio-'));
  state.ownerRoot = path.join(state.appRoot, 'owners', 'test-owner');
  workspace = path.join(state.ownerRoot, 'bots', 'bot-a', 'workspace');
  await fs.mkdir(workspace, { recursive: true });
  source = path.join(workspace, 'report (audio).wav');
  await fs.writeFile(source, wave);
  href = 'xdt-audio://local/?path=' + encodeURIComponent(source);
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE sessions (id TEXT, source TEXT, status TEXT, hidden_at INTEGER, remote_host_id TEXT,
      agent_device_id TEXT, orca_role TEXT, working_dir TEXT, cleared_at INTEGER);
    CREATE TABLE messages (id TEXT, session_id TEXT, role TEXT, content TEXT, rewind_at INTEGER, created_at INTEGER);
    CREATE TABLE bot_session_links (session_id TEXT, bot_id TEXT, role TEXT);
    CREATE TABLE bot_profiles (id TEXT, hidden_at INTEGER, status TEXT);
    INSERT INTO bot_profiles VALUES ('bot-a', NULL, 'active');
    INSERT INTO bot_session_links VALUES ('session-a', 'bot-a', 'canonical');
  `);
  db.prepare(`INSERT INTO sessions VALUES ('session-a', 'bot', 'active', NULL, NULL, NULL, NULL, ?, NULL)`).run(workspace);
  db.prepare(`INSERT INTO messages VALUES ('message-a', 'session-a', 'assistant', ?, NULL, 100)`).run(JSON.stringify(`[音频](${href})`));
  const snapshot = { userId: 'test-owner', client: { query: vi.fn((sql, args) => db.prepare(sql).all(...args)) } };
  state.snapshot.mockReturnValue(snapshot);
  state.upload.mockReset().mockImplementation((bytes, options) => {
    options.assertCurrent();
    return { key: 'verified-object.wav', size: bytes.length, contentType: options.contentType };
  });
});

afterEach(async () => {
  db.close();
  await fs.rm(state.appRoot, { recursive: true, force: true });
});

it('serves bytes from the exact workspace message and leaves metadata-only requests private', async () => {
  await expect(fetchBotHistoryFile({ ...input(), prepareOnly: true, metadataOnly: true }, assertDevice))
    .resolves.toMatchObject({ ossKey: '', mimeType: 'audio/wav', size: wave.length, transferRequired: true });
  expect(state.upload).not.toHaveBeenCalled();
  await expect(fetchBotHistoryFile(input(), assertDevice))
    .resolves.toEqual({ ossKey: '', mimeType: 'audio/wav', size: wave.length, inlineBase64: wave.toString('base64') });
  expect(state.upload).not.toHaveBeenCalled();
});

it('uses the private signed transfer for audio above the inline limit', async () => {
  const body = Buffer.concat([wave, Buffer.alloc(256 * 1024)]);
  body.writeUInt32LE(body.length - 8, 4);
  body.writeUInt32LE(body.length - 44, 40);
  await fs.writeFile(source, body);
  await expect(fetchBotHistoryFile(input(), assertDevice)).resolves.toEqual({
    ossKey: 'verified-object.wav', size: body.length, mimeType: 'audio/wav',
  });
  expect(state.upload).toHaveBeenCalledWith(body, expect.objectContaining({ ext: 'wav', contentType: 'audio/wav' }));
});

it('recognizes a used Markdown definition in archived personal BOT history', async () => {
  db.exec(`UPDATE sessions SET status='archived'; UPDATE bot_session_links SET role='history';`);
  db.prepare('UPDATE messages SET content = ?').run(JSON.stringify({ text: `[音频][clip]\n\n[clip]: ${href}` }));
  await expect(fetchBotHistoryFile(input(), assertDevice)).resolves.toMatchObject({ inlineBase64: wave.toString('base64') });
});

it.each([
  "UPDATE sessions SET cleared_at = 100", "UPDATE sessions SET source = 'desktop'",
  "UPDATE sessions SET remote_host_id = 'other'", "UPDATE sessions SET agent_device_id = 'other'",
  "UPDATE messages SET role = 'user'", 'UPDATE messages SET rewind_at = 101',
  "UPDATE bot_session_links SET role = 'group'", "UPDATE bot_profiles SET hidden_at = 101",
])('rejects outside current visible assistant history after %s', async (change) => {
  db.exec(change);
  await expect(fetchBotHistoryFile(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  expect(state.upload).not.toHaveBeenCalled();
});

it('rejects text that does not render as an exact link', async () => {
  db.prepare('UPDATE messages SET content = ?').run(JSON.stringify(`\`[音频](${href})\`\n\n[unused]: ${href}`));
  await expect(fetchBotHistoryFile(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  await expect(fetchBotHistoryFile(input(href, 'another-message'), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  expect(state.upload).not.toHaveBeenCalled();
});

it('keeps the canonical workspace boundary and enforces actual audio bytes', async () => {
  const unrelated = path.join(state.appRoot, 'other.wav');
  await fs.writeFile(unrelated, wave);
  await fs.unlink(source);
  await fs.symlink(unrelated, source);
  await expect(fetchBotHistoryFile(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  await fs.unlink(source);
  await fs.writeFile(source, 'not audio');
  await expect(fetchBotHistoryFile(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  db.prepare('UPDATE sessions SET working_dir = ?').run(state.appRoot);
  await expect(fetchBotHistoryFile(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  expect(state.upload).not.toHaveBeenCalled();
});

it('rejects revoked devices before reading bytes and rechecks history for delayed replies', async () => {
  assertDevice.mockImplementation(() => { throw new Error('access revoked'); });
  await expect(fetchBotHistoryFile(input(), assertDevice)).rejects.toThrow('access revoked');
  expect(state.upload).not.toHaveBeenCalled();
  await expect(assertBotHistoryFileAvailable(input())).resolves.toBeUndefined();
  db.exec('UPDATE sessions SET cleared_at = 100');
  await expect(assertBotHistoryFileAvailable(input())).rejects.toThrow('BOT audio is unavailable');
  state.ownerCurrent = false;
  await expect(assertBotHistoryFileAvailable(input())).rejects.toThrow('BOT audio is unavailable');
});

describe('BOT history HTML', () => {
  const html = Buffer.from('<!doctype html><title>英语词汇</title><script>function start() {}</script>');
  const denied = 'BOT HTML is unavailable';

  async function addHtml(filename = '学习笔记 (第一课).html', encoded = false) {
    const filePath = path.join(workspace, filename);
    const href = encoded ? encodeURI(filePath) : filePath;
    await fs.writeFile(filePath, html);
    db.prepare('UPDATE messages SET content = ?').run(JSON.stringify({ text: `[学习笔记](<${href}>)` }));
    const args = { url: 'olume-bot-html://history?' + new URLSearchParams({
      sessionId: 'session-a', messageId: 'message-a', href,
    }) };
    return { filePath, args };
  }

  it.each([['学习笔记 (第一课).html', false], ['词汇笔记.htm', true]] as const)(
    'returns only explicitly referenced workspace HTML %s inline and rereads it on a fresh request',
    async (filename, encoded) => {
      const { args, filePath } = await addHtml(filename, encoded);
      const metadata = { ossKey: '', mimeType: 'text/html', size: html.length };
      await expect(fetchBotHistoryFile({ ...args, prepareOnly: true, metadataOnly: true }, assertDevice)).resolves.toEqual(metadata);
      await expect(fetchBotHistoryFile(args, assertDevice)).resolves.toEqual({ ...metadata, inlineBase64: html.toString('base64') });
      const updated = Buffer.concat([html, Buffer.from('<p>new</p>')]);
      await fs.writeFile(filePath, updated);
      await expect(fetchBotHistoryFile(args, assertDevice)).resolves.toEqual({
        ...metadata, size: updated.length, inlineBase64: updated.toString('base64'),
      });
      expect(state.upload).not.toHaveBeenCalled();
    },
  );

  it('checks the active owner, device, and exact visible history before replies and replay', async () => {
    const { args } = await addHtml();
    await expect(assertBotHistoryFileAvailable(args)).resolves.toBeUndefined();
    assertDevice.mockImplementationOnce(() => { throw new Error('access revoked'); });
    await expect(fetchBotHistoryFile(args, assertDevice)).rejects.toThrow('access revoked');
    state.ownerCurrent = false;
    await expect(assertBotHistoryFileAvailable(args)).rejects.toThrow(denied);
    state.ownerCurrent = true;
    db.exec('UPDATE messages SET rewind_at = 101');
    await expect(assertBotHistoryFileAvailable(args)).rejects.toThrow(denied);
    await expect(fetchBotHistoryFile(args, assertDevice)).rejects.toThrow(denied);
    expect(state.upload).not.toHaveBeenCalled();
  });

  it('rejects HTML which escapes the workspace, aliases another file type, or exceeds inline limits', async () => {
    const { args, filePath } = await addHtml();
    const outside = path.join(state.appRoot, 'unrelated.html');
    const nonHtml = path.join(workspace, 'unrelated.txt');
    await fs.writeFile(outside, html);
    await fs.writeFile(nonHtml, html);
    for (const target of [outside, nonHtml]) {
      await fs.unlink(filePath);
      await fs.symlink(target, filePath);
      await expect(fetchBotHistoryFile(args, assertDevice)).rejects.toThrow(denied);
    }
    await fs.unlink(filePath);
    await fs.writeFile(filePath, Buffer.alloc(256 * 1024 + 1, 32));
    await expect(fetchBotHistoryFile(args, assertDevice)).rejects.toThrow(denied);
    await expect(fetchBotHistoryFile({ ...args, prepareOnly: true, metadataOnly: true }, assertDevice)).rejects.toThrow(denied);
    expect(state.upload).not.toHaveBeenCalled();
  });
});
