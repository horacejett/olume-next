import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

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

import { assertBotHistoryAudioAvailable, fetchBotHistoryAudio } from '../botHistoryAudio';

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
  await expect(fetchBotHistoryAudio({ ...input(), prepareOnly: true, metadataOnly: true }, assertDevice))
    .resolves.toMatchObject({ ossKey: '', mimeType: 'audio/wav', size: wave.length, transferRequired: true });
  expect(state.upload).not.toHaveBeenCalled();
  await expect(fetchBotHistoryAudio(input(), assertDevice))
    .resolves.toEqual({ ossKey: 'verified-object.wav', mimeType: 'audio/wav', size: wave.length });
  expect(state.upload).toHaveBeenCalledWith(wave, expect.objectContaining({ ext: 'wav', contentType: 'audio/wav' }));
});

it('recognizes a used Markdown definition in archived personal BOT history', async () => {
  db.exec(`UPDATE sessions SET status='archived'; UPDATE bot_session_links SET role='history';`);
  db.prepare('UPDATE messages SET content = ?').run(JSON.stringify({ text: `[音频][clip]\n\n[clip]: ${href}` }));
  await expect(fetchBotHistoryAudio(input(), assertDevice)).resolves.toMatchObject({ ossKey: 'verified-object.wav' });
});

it.each([
  "UPDATE sessions SET cleared_at = 100", "UPDATE sessions SET source = 'desktop'",
  "UPDATE sessions SET remote_host_id = 'other'", "UPDATE sessions SET agent_device_id = 'other'",
  "UPDATE messages SET role = 'user'", 'UPDATE messages SET rewind_at = 101',
  "UPDATE bot_session_links SET role = 'group'", "UPDATE bot_profiles SET hidden_at = 101",
])('rejects outside current visible assistant history after %s', async (change) => {
  db.exec(change);
  await expect(fetchBotHistoryAudio(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  expect(state.upload).not.toHaveBeenCalled();
});

it('rejects text that does not render as an exact link', async () => {
  db.prepare('UPDATE messages SET content = ?').run(JSON.stringify(`\`[音频](${href})\`\n\n[unused]: ${href}`));
  await expect(fetchBotHistoryAudio(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  await expect(fetchBotHistoryAudio(input(href, 'another-message'), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  expect(state.upload).not.toHaveBeenCalled();
});

it('keeps the canonical workspace boundary and enforces actual audio bytes', async () => {
  const unrelated = path.join(state.appRoot, 'other.wav');
  await fs.writeFile(unrelated, wave);
  await fs.unlink(source);
  await fs.symlink(unrelated, source);
  await expect(fetchBotHistoryAudio(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  await fs.unlink(source);
  await fs.writeFile(source, 'not audio');
  await expect(fetchBotHistoryAudio(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  db.prepare('UPDATE sessions SET working_dir = ?').run(state.appRoot);
  await expect(fetchBotHistoryAudio(input(), assertDevice)).rejects.toThrow('BOT audio is unavailable');
  expect(state.upload).not.toHaveBeenCalled();
});

it('rejects revoked devices before reading bytes and rechecks history for delayed replies', async () => {
  assertDevice.mockImplementation(() => { throw new Error('access revoked'); });
  await expect(fetchBotHistoryAudio(input(), assertDevice)).rejects.toThrow('access revoked');
  expect(state.upload).not.toHaveBeenCalled();
  await expect(assertBotHistoryAudioAvailable(input())).resolves.toBeUndefined();
  db.exec('UPDATE sessions SET cleared_at = 100');
  await expect(assertBotHistoryAudioAvailable(input())).rejects.toThrow('BOT audio is unavailable');
  state.ownerCurrent = false;
  await expect(assertBotHistoryAudioAvailable(input())).rejects.toThrow('BOT audio is unavailable');
});
