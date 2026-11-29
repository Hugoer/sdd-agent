// Spec 8 (WGW9, plan WP18, WP34): the setup command (`npm ci`), run in the run's worktree as the developer's own
// account (WG13): no shell, in its own process group, 15 minutes at most, only its last lines kept.
import { Injectable, Logger } from '@nestjs/common';
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { InterruptedError } from '../contracts/interrupted-error.js';
import { commandEnv } from './command-env.js';
import { blankEnvValues, type EnvValue } from './env-file.js';

/** WGW9: a constant until the usage data says otherwise (spec "Out of scope"). */
export const SETUP_TIME_LIMIT_MS = 15 * 60_000;
/** WP18: `SIGKILL` this long after a `SIGTERM` the command didn't obey. */
const KILL_GRACE_MS = 10_000;
const TAIL_LINES = 20;
const LINE_MAX = 300;
const TAIL_MAX = 4_000;
/** The output kept while the command runs: far more than the tail needs. */
const KEEP_CHARS = 64 * 1024;
/** WP18: a signal the bot didn't send that means "stopping", not "broken": the pass goes back to the queue. */
const STOPPING_SIGNALS: readonly string[] = ['SIGTERM', 'SIGINT', 'SIGHUP'];

export interface SetupResult {
  /** As configured (`WORKSPACE_SETUP_COMMAND`). */
  command: string;
  /** Null when the time ran out. */
  exitCode: number | null;
  timedOut: boolean;
  /** Its last lines, the env file's values blanked; '' when it printed nothing. */
  tail: string;
  ms: number;
}

/** WGW9: one program and its arguments, split on spaces (the schema refused shell operators); null when empty. */
export function parseSetupCommand(
  command: string,
): { program: string; args: string[] } | null {
  const [program, ...args] = command.split(' ').filter(Boolean);
  return program ? { program, args } : null;
}

/** WGW9: the last 20 lines, each cut at 300 characters, 4,000 in all; trailing blank lines dropped. */
export function tailOf(output: string): string {
  const lines = output.split('\n').map((line) => line.replace(/\r$/, ''));
  while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
  let tail = lines
    .slice(-TAIL_LINES)
    .map((line) => (line.length > LINE_MAX ? line.slice(0, LINE_MAX) : line));
  while (tail.join('\n').length > TAIL_MAX) tail = tail.slice(1);
  return tail.join('\n');
}

interface SetupRecord {
  pid: number;
  /** `ps -o lstart=`: a reused process id has another start time (WP34). */
  started: string;
}

@Injectable()
export class SetupCommandRunner {
  private readonly logger = new Logger(SetupCommandRunner.name);
  /** The command running now (one coding job at a time), so a shutdown can stop it (WGW27). */
  private stopRunning: (() => void) | null = null;

  /**
   * Runs the command in `folder`. Resolves with its result, also when it failed or ran out of time; rejects with
   * an InterruptedError on `abort()` or a stopping signal the bot didn't send, and with a plain (transient) error
   * for any other such signal. While it runs, `record` holds its process id and start time (WP34).
   */
  async run(
    folder: string,
    options: {
      command: string;
      record: string;
      envValues: readonly EnvValue[];
      timeLimitMs?: number;
    },
  ): Promise<SetupResult> {
    const parsed = parseSetupCommand(options.command);
    if (!parsed) throw new Error('there is no setup command to run');
    return this.runProgram(folder, { ...options, ...parsed });
  }

  /** As `run()`, for a program and its arguments as given (spec 9's `runCommand`: an argument may hold spaces). */
  async runProgram(
    folder: string,
    options: {
      program: string;
      args: readonly string[];
      /** How the result names it. */
      command: string;
      record: string;
      envValues: readonly EnvValue[];
      timeLimitMs?: number;
    },
  ): Promise<SetupResult> {
    const parsed = { program: options.program, args: [...options.args] };
    const started = Date.now();
    const result = (
      exitCode: number | null,
      timedOut: boolean,
      output: string,
    ) => ({
      command: options.command,
      exitCode,
      timedOut,
      tail: tailOf(blankEnvValues(output, options.envValues)),
      ms: Date.now() - started,
    });

    const child = spawn(parsed.program, parsed.args, {
      cwd: folder,
      env: commandEnv(),
      detached: true, // its own process group: every kill reaches npm's children too (WP18)
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let kept = '';
    let cut = false;
    const take = (chunk: string) => {
      kept += chunk;
      if (kept.length > KEEP_CHARS) {
        kept = kept.slice(-KEEP_CHARS);
        cut = true;
      }
    };
    child.stdout.setEncoding('utf8').on('data', take);
    child.stderr.setEncoding('utf8').on('data', take);

    let sent: 'timeout' | 'shutdown' | null = null;
    let grace: NodeJS.Timeout | undefined;
    const stop = (why: 'timeout' | 'shutdown') => {
      if (sent || child.pid === undefined) return;
      sent = why;
      killGroup(child.pid, 'SIGTERM');
      const pid = child.pid;
      grace = setTimeout(() => killGroup(pid, 'SIGKILL'), KILL_GRACE_MS);
    };
    const limit = setTimeout(
      () => stop('timeout'),
      options.timeLimitMs ?? SETUP_TIME_LIMIT_MS,
    );
    this.stopRunning = () => stop('shutdown');

    const ended = new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      error?: NodeJS.ErrnoException;
    }>((resolve) => {
      child.once('error', (error) =>
        resolve({ code: null, signal: null, error }),
      );
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    if (child.pid !== undefined)
      await this.writeRecord(options.record, child.pid);
    const { code, signal, error } = await ended;
    clearTimeout(limit);
    clearTimeout(grace);
    this.stopRunning = null;
    await rm(options.record, { force: true });

    // A partial first line (the kept output was cut) could hold part of an env value: never shown.
    const output = cut ? kept.slice(kept.indexOf('\n') + 1) : kept;
    if (error) {
      // The program couldn't start: the shell's own exit codes and words.
      const notFound = error.code === 'ENOENT';
      return result(
        notFound ? 127 : 126,
        false,
        `${parsed.program}: ${notFound ? 'command not found' : `could not start (${error.code ?? error.message})`}`,
      );
    }
    if (sent === 'shutdown')
      throw new InterruptedError(
        'the setup command was stopped: the app is shutting down',
      );
    if (sent === 'timeout') return result(null, true, output);
    if (signal) {
      const message = `the setup command was stopped by ${signal}, not by the bot`;
      if (STOPPING_SIGNALS.includes(signal))
        throw new InterruptedError(message);
      throw new Error(message);
    }
    return result(code, false, output);
  }

  /** WGW27: a shutdown stops the running command (its group); its `run()` then rejects with an InterruptedError. */
  abort(): void {
    this.stopRunning?.();
  }

  /**
   * WP34: a setup command left running by a `kill -9` of the app keeps writing into its folder. Its group is
   * killed when the recorded process is still alive with the recorded start time. True when it killed one.
   */
  async killLeftover(record: string): Promise<boolean> {
    let saved: SetupRecord;
    try {
      saved = JSON.parse(await readFile(record, 'utf8')) as SetupRecord;
    } catch {
      return false;
    }
    const alive =
      Number.isInteger(saved.pid) &&
      saved.pid > 1 &&
      (await processStart(saved.pid)) === saved.started;
    if (alive) {
      this.logger.warn(
        `setup command ${saved.pid} left running by an earlier app: stopping its process group`,
      );
      await killAndWait(saved.pid);
    }
    await rm(record, { force: true });
    return alive;
  }

  private async writeRecord(record: string, pid: number): Promise<void> {
    const started = await processStart(pid);
    if (started === null) return; // already over
    await mkdir(dirname(record), { recursive: true });
    await writeFile(
      record,
      JSON.stringify({ pid, started } satisfies SetupRecord),
    );
  }
}

/** `ps -o lstart=`: the process's start time, or null when there is no such process. */
function processStart(pid: number): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'ps',
      ['-o', 'lstart=', '-p', String(pid)],
      { env: commandEnv(), encoding: 'utf8' },
      (error, stdout) => resolve(error ? null : stdout.trim() || null),
    );
  });
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** `SIGTERM` to the group, `SIGKILL` after the grace period, then wait until it's gone. */
async function killAndWait(pid: number): Promise<void> {
  killGroup(pid, 'SIGTERM');
  for (let waited = 0; waited < KILL_GRACE_MS && groupAlive(pid); waited += 100)
    await sleep(100);
  if (!groupAlive(pid)) return;
  killGroup(pid, 'SIGKILL');
  for (let waited = 0; waited < 2_000 && groupAlive(pid); waited += 100)
    await sleep(100);
}
