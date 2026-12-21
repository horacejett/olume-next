// Copyright 2026 XD Inc. Apache-2.0. OLUME 适配 makecindy/cindy v0.1.198 llamaCppProcess.test.ts。
import { describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { PassThrough } from 'node:stream';
import { visitWindowsListener } from '../windowsLlamaListener.js';
import { llamaCppProcessCommand } from '../llamaCppProcess.js';

const execHelper = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: execHelper,
}));

const listener = `require('node:net').createServer().listen(0,'127.0.0.1',function(){console.log(JSON.stringify({port:this.address().port}))});`;
const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (value: boolean) => {
      socket.destroy();
      resolve(value);
    };
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.setTimeout(500, () => finish(true));
  });

describe('llama.cpp process ownership', () => {
  it('keeps Windows non-detached spawning free of shell wrapping', () => {
    expect(llamaCppProcessCommand('server.exe', ['--port', '11435'], 'win32')).toEqual({
      binary: 'server.exe',
      args: ['--port', '11435'],
    });
  });
  it('passes paths and arguments positionally to the OLUME owner guard on POSIX', () => {
    const binary = '/tmp/Model Folder/llama-server';
    const args = ['--models-dir', '/tmp/示例 (local)'];
    const command = llamaCppProcessCommand(binary, args, 'darwin');
    expect(command.binary).toBe('/bin/sh');
    expect(command.args.slice(2)).toEqual(['olume-llamacpp', binary, ...args]);
  });
  it.skipIf(process.platform === 'win32').each(['owner-kill', 'pipe-close', 'stop'] as const)(
    'releases router and descendant ports on %s',
    async (action) => {
      const program = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(listener)}],{stdio:['ignore','inherit','inherit']});${listener}`;
      const command = llamaCppProcessCommand(process.execPath, ['-e', program]);
      const owner = spawn(
        process.execPath,
        [
          '-e',
          `
      const child=require('node:child_process').spawn(${JSON.stringify(command.binary)},${JSON.stringify(command.args)},{detached:true,stdio:['pipe','pipe','inherit']});
      console.log(JSON.stringify({group:child.pid})); child.stdout.pipe(process.stdout);
      process.stdin.on('data',()=>child.kill('SIGTERM'));
      process.stdin.on('end',()=>child.stdin.end());
    `,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] },
      );
      let buffer = '';
      let group = 0;
      const ports: number[] = [];
      owner.stdout!.on('data', (chunk) => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
          const value = JSON.parse(buffer.slice(0, end));
          buffer = buffer.slice(end + 1);
          if (value.group) group = value.group;
          if (value.port) ports.push(value.port);
        }
      });
      try {
        await expect.poll(() => ports.length, { timeout: 8000 }).toBe(2);
        if (action === 'owner-kill') owner.kill('SIGKILL');
        else if (action === 'pipe-close') owner.stdin!.end();
        else owner.stdin!.write('stop');
        await expect
          .poll(async () => Promise.all(ports.map(listening)), { timeout: 8000 })
          .toEqual([false, false]);
      } finally {
        owner.kill('SIGKILL');
        if (group) {
          try {
            process.kill(-group, 'SIGKILL');
          } catch {
            // 子进程组已退出。
          }
        }
      }
    },
    20_000,
  );
});

describe('Windows local listener helper', () => {
  it.each(['confirmed', 'pid mismatch', 'owner changed', 'cancelled'])(
    'only sends confirmation to the system helper for a current owner (%s)',
    async (scenario) => {
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      const input = vi.fn();
      stdin.setEncoding('utf8').on('data', input);
      execHelper.mockReturnValueOnce({ stdin, stdout });
      const controller = new AbortController();
      const authorize = vi.fn(() => {
        if (scenario === 'owner changed') throw new Error('OWNER_CHANGED');
        if (scenario === 'cancelled') controller.abort();
      });
      vi.stubEnv('SystemRoot', 'D:\\Windows');
      vi.stubEnv('HF_TOKEN', 'fixture-only');
      try {
        const work = visitWindowsListener(11435, 321, controller.signal, authorize);
        const [bin, args, options, finish] = execHelper.mock.calls.at(-1)!;
        expect(bin).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
        expect(args).toContain('-NoProfile');
        expect(options).toMatchObject({
          windowsHide: true,
          env: {
            SystemRoot: 'D:\\Windows',
            OLUME_LLAMA_PORT: '11435',
            OLUME_LLAMA_PID: '321',
            OLUME_LLAMA_RECOVER: '1',
          },
        });
        expect(options.env).not.toHaveProperty('HF_TOKEN');
        stdout.end(scenario === 'pid mismatch' ? '322 123456789\r\n' : '321 123456789\r\n');
        if (scenario === 'confirmed') {
          await vi.waitFor(() => expect(input).toHaveBeenCalledWith('321 123456789\n'));
          finish(null);
          await expect(work).resolves.toEqual({ pid: 321, created: '123456789' });
        } else {
          if (scenario === 'cancelled')
            await expect(work).rejects.toMatchObject({ name: 'AbortError' });
          else
            await expect(work).rejects.toThrow(
              scenario === 'pid mismatch' ? 'PORT_CONFLICT' : 'OWNER_CHANGED',
            );
          expect(input).not.toHaveBeenCalled();
          if (scenario === 'pid mismatch') expect(authorize).not.toHaveBeenCalled();
        }
      } finally {
        vi.unstubAllEnvs();
        stdin.destroy();
        stdout.destroy();
      }
    },
  );
});
