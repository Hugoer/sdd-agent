import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { InterruptedError } from '../contracts/interrupted-error.js';
import {
  parseSetupCommand,
  SetupCommandRunner,
  tailOf,
} from './setup-command.js';

const dir = realpathSync(mkdtempSync(join(tmpdir(), 'setup-command-')));
const record = join(dir, '.sdd-agent', '42-run-2.setup');
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check: () => boolean, ms = 5_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('until: timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const recordedPid = () =>
  (JSON.parse(readFileSync(record, 'utf8')) as { pid: number }).pid;

describe('parseSetupCommand (WGW9)', () => {
  it('splits on spaces into a program and its arguments', () => {
    expect(parseSetupCommand('npm ci')).toEqual({
      program: 'npm',
      args: ['ci'],
    });
    expect(parseSetupCommand('  npm   ci  --registry x ')).toEqual({
      program: 'npm',
      args: ['ci', '--registry', 'x'],
    });
  });

  it('is null when empty: nothing runs', () => {
    expect(parseSetupCommand('')).toBeNull();
    expect(parseSetupCommand('   ')).toBeNull();
  });
});

describe('tailOf (WGW9)', () => {
  it('keeps the last 20 lines, dropping trailing blank ones', () => {
    const output = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join(
      '\n',
    );
    const tail = tailOf(`${output}\n\n\n`).split('\n');
    expect(tail).toHaveLength(20);
    expect(tail[0]).toBe('line 31');
    expect(tail[19]).toBe('line 50');
  });

  it('cuts each line at 300 characters and keeps 4,000 in all', () => {
    const long = 'x'.repeat(1_000);
    const tail = tailOf(Array.from({ length: 20 }, () => long).join('\n'));
    for (const line of tail.split('\n')) expect(line).toHaveLength(300);
    expect(tail.length).toBeLessThanOrEqual(4_000);
    expect(tail.split('\n')).toHaveLength(13); // 13 × 301 − 1 = 3,912
  });

  it('is empty for no output, and drops carriage returns', () => {
    expect(tailOf('')).toBe('');
    expect(tailOf('a\r\nb\r\n')).toBe('a\nb');
  });
});

describe('SetupCommandRunner.run (WGW9, WP18)', () => {
  const runner = new SetupCommandRunner();
  const run = (command: string, timeLimitMs?: number) =>
    runner.run(dir, { command, record, envValues: [], timeLimitMs });

  it('exit code 0, with its output', async () => {
    const result = await run('seq 1 3');
    expect(result).toMatchObject({
      command: 'seq 1 3',
      exitCode: 0,
      timedOut: false,
      tail: '1\n2\n3',
    });
    expect(result.ms).toBeGreaterThanOrEqual(0);
    expect(existsSync(record)).toBe(false);
  });

  it('a failure keeps its exit code; no output is an empty tail', async () => {
    expect(await run('false')).toMatchObject({ exitCode: 1, tail: '' });
  });

  it('runs in the folder, with the setup environment (no bot variable)', async () => {
    process.env.GOOGLE_API_KEY = 'canary-google-key';
    try {
      const pwd = await run('pwd');
      expect(pwd.tail).toBe(dir);
      const printed = await run('printenv GOOGLE_API_KEY');
      expect(printed).toMatchObject({ exitCode: 1, tail: '' });
    } finally {
      delete process.env.GOOGLE_API_KEY;
    }
  });

  it('blanks the env file’s values in the output', async () => {
    const result = await runner.run(dir, {
      command: 'echo token=spec8-check-0001',
      record,
      envValues: [{ name: 'SANDBOX_TEST_SECRET', value: 'spec8-check-0001' }],
    });
    expect(result.tail).toBe('token=[REDACTED: env SANDBOX_TEST_SECRET]');
  });

  it('a program that does not exist: exit code 127, "command not found"', async () => {
    expect(await run('no-such-program-sdd-agent ci')).toMatchObject({
      exitCode: 127,
      tail: 'no-such-program-sdd-agent: command not found',
    });
  });

  it('out of time: no exit code, and its process group is gone', async () => {
    const result = run('sleep 30', 200);
    await until(() => existsSync(record));
    const pid = recordedPid();
    expect(await result).toMatchObject({ exitCode: null, timedOut: true });
    expect(alive(pid)).toBe(false);
    expect(existsSync(record)).toBe(false);
  });

  it('SIGTERM from outside (a watch reload) interrupts the pass: never a failed setup', async () => {
    const result = run('sleep 30');
    await until(() => existsSync(record));
    process.kill(recordedPid(), 'SIGTERM');
    await expect(result).rejects.toBeInstanceOf(InterruptedError);
  });

  it('SIGKILL from outside is a transient error, not an interruption', async () => {
    const result = run('sleep 30');
    await until(() => existsSync(record));
    process.kill(recordedPid(), 'SIGKILL');
    const error = await result.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InterruptedError);
    expect(error).toMatchObject({
      message: 'the setup command was stopped by SIGKILL, not by the bot',
    });
  });

  it('abort() (a shutdown) stops it within a second: an interruption', async () => {
    const started = Date.now();
    const result = run('sleep 30');
    await until(() => existsSync(record));
    const pid = recordedPid();
    runner.abort();
    await expect(result).rejects.toBeInstanceOf(InterruptedError);
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(alive(pid)).toBe(false);
  });
});

describe('SetupCommandRunner.killLeftover (WP34)', () => {
  const runner = new SetupCommandRunner();

  /** A `sleep 30` in its own group, as an earlier app's setup command left running by a `kill -9`. */
  async function leftover(started?: string): Promise<number> {
    const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    child.unref();
    const pid = child.pid!;
    const { execFileSync } = await import('node:child_process');
    const lstart = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
    }).trim();
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(dir, '.sdd-agent'), { recursive: true });
    writeFileSync(record, JSON.stringify({ pid, started: started ?? lstart }));
    return pid;
  }

  it('kills a recorded command still alive with its start time, and removes the record', async () => {
    const pid = await leftover();
    expect(await runner.killLeftover(record)).toBe(true);
    expect(alive(pid)).toBe(false);
    expect(existsSync(record)).toBe(false);
  });

  it('kills nothing when the process id now has another start time (a reused id)', async () => {
    const pid = await leftover('Thu Jan  1 00:00:00 1970');
    try {
      expect(await runner.killLeftover(record)).toBe(false);
      expect(alive(pid)).toBe(true);
      expect(existsSync(record)).toBe(false);
    } finally {
      process.kill(-pid, 'SIGKILL');
    }
  });

  it('does nothing without a record', async () => {
    expect(await runner.killLeftover(join(dir, 'none.setup'))).toBe(false);
  });
});
