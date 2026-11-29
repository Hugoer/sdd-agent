// Spec 8 (WGW4–WGW8, plan WP17, WP31, WP37): the one way the bot runs git. An argument array (no shell), the bot's
// isolated settings, a minimal environment, a token only on the two commands that reach GitHub, and guards that
// refuse what "Git as the bot" → "Never" lists, before git runs.
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import type { Env } from '../config/env.schema.js';
import { ProviderError } from '../contracts/provider-error.js';
import { WorkspaceError } from '../contracts/workspace-error.js';
import { gitEnv, identityEnv, tokenEnv } from './command-env.js';

/** WP20: the bot's ignore file in `WORKSPACE_WORKTREES_PATH`, passed to every git command (`core.excludesFile`). */
export const BOT_IGNORE_FILE = '.sdd-agent-ignore';
/** WGW4: where the fetched base branch goes; the developer's `origin/*`, `FETCH_HEAD` and branches never change. */
export const BASE_REF_PREFIX = 'refs/sdd-agent/base/';

const NETWORK_TIMEOUT_MS = 10 * 60_000;
const LOCAL_TIMEOUT_MS = 2 * 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

/** WGW5, plus WP37's attributes file: per command, on top of the isolated environment. */
const ISOLATION = [
  'core.hooksPath=/dev/null',
  'credential.helper=',
  'commit.gpgsign=false',
  'core.fsmonitor=false',
  'gc.auto=0',
  'maintenance.auto=false',
  'core.attributesFile=/dev/null',
];

/** WP17: how GitHub refuses a fetch (the plan's git probe, 2026-11-29); anything else is the network's. */
const FETCH_REFUSED = [
  /couldn't find remote ref/i,
  /Repository not found/i,
  /could not read Username/i,
  /returned error: 40[34]/i,
  /Authentication failed/i,
  /Invalid username or token/i,
];

/**
 * Where a command runs (WP31): the developer's clone, through its git folder only (`--git-dir`, never in its
 * working tree); one of the bot's worktrees (a folder inside `WORKSPACE_WORKTREES_PATH`); or no repository.
 */
export type GitPlace = 'clone' | 'none' | { worktree: string };

export interface GitRunOptions {
  /** An installation token for this one command: `fetch` and `push` only (WGW6). */
  token?: string;
  /** The bot's identity: `commit` only. */
  identity?: { name: string; email: string };
}

export interface GitResult {
  stdout: string;
  stderr: string;
}

/** A git command failed: its exit code, its error text and the arguments; never its environment. */
export class GitError extends Error {
  override readonly name = 'GitError';

  constructor(
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stderr: string,
    readonly timedOut: boolean,
  ) {
    const line = stderr.trim().split('\n')[0]?.slice(0, 300) ?? '';
    super(
      `git ${args[0] ?? ''} ${timedOut ? 'ran out of time' : `failed (exit code ${exitCode ?? 'none'})`}${line ? `: ${line}` : ''}`,
    );
  }
}

/** WP31: a call the runner refuses. A bug in the bot, thrown before git runs. */
export class GitRefusedError extends Error {
  override readonly name = 'GitRefusedError';

  constructor(command: string | undefined, why: string) {
    super(`git ${command ?? '(nothing)'} refused: ${why}`);
  }
}

@Injectable()
export class GitRunner {
  private readonly clone: string;
  private readonly worktrees: string;

  constructor(config: ConfigService<Env, true>) {
    this.clone = config.get('WORKSPACE_REPO_PATH', { infer: true });
    this.worktrees = config.get('WORKSPACE_WORKTREES_PATH', { infer: true });
  }

  /** The bot's ignore file (WP20). */
  get ignoreFile(): string {
    return join(this.worktrees, BOT_IGNORE_FILE);
  }

  async run(
    place: GitPlace,
    args: readonly string[],
    options: GitRunOptions = {},
  ): Promise<GitResult> {
    const { cwd, gitDir } = this.check(place, args, options);
    const env = {
      ...gitEnv(),
      ...(options.token !== undefined ? tokenEnv(options.token) : {}),
      ...(options.identity ? identityEnv(options.identity) : {}),
    };
    const argv = [
      ...ISOLATION.flatMap((setting) => ['-c', setting]),
      '-c',
      `core.excludesFile=${this.ignoreFile}`,
      ...(gitDir ? [`--git-dir=${gitDir}`] : []),
      ...args,
    ];
    const timeout =
      args[0] === 'fetch' || args[0] === 'push'
        ? NETWORK_TIMEOUT_MS
        : LOCAL_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      execFile(
        'git',
        argv,
        { cwd, env, timeout, maxBuffer: MAX_BUFFER, encoding: 'utf8' },
        (error, stdout, stderr) => {
          if (!error) {
            resolve({ stdout, stderr });
            return;
          }
          const timedOut =
            error.killed === true &&
            error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
          reject(
            new GitError(
              args,
              typeof error.code === 'number' ? error.code : null,
              stderr,
              timedOut,
            ),
          );
        },
      );
    });
  }

  /**
   * WGW4, WGW6: the base branch into the hidden ref, with this command's own token; its commit. A refusal GitHub
   * gives is permanent (`workspace-fetch`, WP17); anything else is transient (retried, then `provider-error`).
   */
  async fetchBase(
    remoteUrl: string,
    token: string,
    base: string,
  ): Promise<string> {
    const ref = `${BASE_REF_PREFIX}${base}`;
    try {
      await this.run(
        'clone',
        [
          'fetch',
          '--no-tags',
          '--no-write-fetch-head',
          remoteUrl,
          `+refs/heads/${base}:${ref}`,
        ],
        { token },
      );
    } catch (error) {
      throw fetchFailure(error, base);
    }
    const { stdout } = await this.run('clone', [
      'rev-parse',
      '--verify',
      `${ref}^{commit}`,
    ]);
    return stdout.trim();
  }

  private check(
    place: GitPlace,
    args: readonly string[],
    options: GitRunOptions,
  ): { cwd: string; gitDir?: string } {
    const [command, ...rest] = args;
    if (
      command === undefined ||
      (command.startsWith('-') && command !== '--version')
    )
      throw new GitRefusedError(command, 'the arguments start with a command');
    if (
      options.token !== undefined &&
      command !== 'fetch' &&
      command !== 'push'
    )
      throw new GitRefusedError(command, 'a token only for fetch and push');
    if (options.identity && command !== 'commit')
      throw new GitRefusedError(command, 'the identity only for commit');
    const anywhere = command === '--version' || command === 'check-ref-format';
    if (anywhere && command === '--version' && rest.length > 0)
      throw new GitRefusedError(command, 'nothing after --version');
    if (place === 'none') {
      if (!anywhere)
        throw new GitRefusedError(command, 'it needs a repository');
      // `/` is in no repository: git can't find one by walking up from it.
      return { cwd: '/' };
    }
    const gitDir = join(this.clone, '.git');
    if (place === 'clone') {
      if (!anywhere) this.checkInClone(command, rest);
      return { cwd: gitDir, gitDir };
    }
    const folder = this.worktreeFolder(place.worktree);
    if (folder === null)
      throw new GitRefusedError(
        command,
        'a worktree is a folder inside WORKSPACE_WORKTREES_PATH',
      );
    if (!anywhere) checkInWorktree(command, rest);
    return { cwd: folder };
  }

  /** WP31: in the clone only these, all through its git folder. */
  private checkInClone(command: string, rest: readonly string[]): void {
    switch (command) {
      case 'rev-parse':
        return;
      case 'config':
        return checkConfigRead(rest);
      case 'fetch':
        return checkFetch(rest);
      case 'worktree':
        return this.checkWorktreeCommand(rest);
      default:
        throw new GitRefusedError(command, 'not a command for the clone');
    }
  }

  /** `worktree add --detach <run folder> <commit>`, `worktree remove <run folder>`, `worktree list`. */
  private checkWorktreeCommand(rest: readonly string[]): void {
    const [sub, ...more] = rest;
    if (sub === 'list' && more.every((a) => a === '--porcelain' || a === '-z'))
      return;
    if (
      sub === 'add' &&
      more.length === 3 &&
      more[0] === '--detach' &&
      this.isRunFolder(more[1]) &&
      !more[2].startsWith('-')
    )
      return;
    if (sub === 'remove' && more.length === 1 && this.isRunFolder(more[0]))
      return;
    throw new GitRefusedError(
      'worktree',
      `only add --detach and remove of a run folder, or list (no prune, no --force)`,
    );
  }

  /** A run's folder: `<WORKSPACE_WORKTREES_PATH>/<name>`, by real path; it may be missing (WP36). */
  private isRunFolder(folder: string): boolean {
    const name = basename(folder);
    if (!isAbsolute(folder) || !/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name))
      return false;
    const parent = realPath(dirname(folder));
    return parent !== null && parent === realPath(this.worktrees);
  }

  /** The real path of a folder inside `WORKSPACE_WORKTREES_PATH`, or null. */
  private worktreeFolder(folder: string): string | null {
    const real = realPath(folder);
    const root = realPath(this.worktrees);
    return real !== null && root !== null && real.startsWith(root + sep)
      ? real
      : null;
  }
}

/** WP17: GitHub's refusal → permanent `workspace-fetch`; anything else (the network, a time-out) → transient. */
export function fetchFailure(error: unknown, base: string): Error {
  if (!(error instanceof GitError))
    return error instanceof Error ? error : new Error(String(error));
  if (!error.timedOut && FETCH_REFUSED.some((text) => text.test(error.stderr)))
    return new WorkspaceError(
      'workspace-fetch',
      `GitHub refused the bot's fetch of \`${base}\`: the branch doesn't exist or the App can't read the repo`,
    );
  return new ProviderError(
    `the bot's fetch of \`${base}\` from GitHub failed (the network or GitHub)`,
    'transient',
  );
}

/** How GitHub (or git, for a non-fast-forward) refuses a push: never retried, the bot never forces (WGW7). */
const PUSH_REFUSED = [
  /\[(remote )?rejected\]/,
  /could not read Username/i,
  /Repository not found/i,
  /returned error: 40[34]/i,
  /Authentication failed/i,
  /Invalid username or token/i,
];

/**
 * WGW26: a refused push → permanent `workspace-push` with GitHub's short reason (`non-fast-forward`, `protected
 * branch hook declined`); anything else (the network, a time-out) → transient.
 */
export function pushFailure(error: unknown, branch: string): Error {
  if (!(error instanceof GitError))
    return error instanceof Error ? error : new Error(String(error));
  if (!error.timedOut && PUSH_REFUSED.some((text) => text.test(error.stderr))) {
    const reason = /\[(?:remote )?rejected\][^(\n]*\(([^)\n]{1,200})\)/.exec(
      error.stderr,
    )?.[1];
    return new WorkspaceError(
      'workspace-push',
      `GitHub refused the bot's push of \`${branch}\`${reason ? ` (${reason})` : ''}`,
    );
  }
  return new ProviderError(
    `the bot's push of \`${branch}\` to GitHub failed (the network or GitHub)`,
    'transient',
  );
}

/** `config --get`, `--get-all` or `--get-regexp` (with `--null`, `--show-origin`, `--name-only`): reads only. */
function checkConfigRead(rest: readonly string[]): void {
  const modes = rest.filter((a) =>
    ['--get', '--get-all', '--get-regexp'].includes(a),
  );
  const options = rest.filter((a) => a.startsWith('-'));
  const positional = rest.filter((a) => !a.startsWith('-'));
  const readOptions = [
    '--get',
    '--get-all',
    '--get-regexp',
    '--null',
    '-z',
    '--show-origin',
    '--name-only',
  ];
  if (
    modes.length === 1 &&
    options.every((a) => readOptions.includes(a)) &&
    positional.length >= 1 &&
    positional.length <= 2
  )
    return;
  throw new GitRefusedError(
    'config',
    'only reads (--get, --get-all, --get-regexp)',
  );
}

/** WGW4: `fetch --no-tags --no-write-fetch-head <url> <branch>:refs/sdd-agent/…`, nothing else. */
function checkFetch(rest: readonly string[]): void {
  const options = rest.filter((a) => a.startsWith('-'));
  const positional = rest.filter((a) => !a.startsWith('-'));
  if (
    options.length === 2 &&
    options.includes('--no-tags') &&
    options.includes('--no-write-fetch-head') &&
    positional.length === 2 &&
    isRemoteUrl(positional[0]) &&
    /^\+?refs\/heads\/[^:*]+:refs\/sdd-agent\/[^:*]+$/.test(positional[1])
  )
    return;
  throw new GitRefusedError(
    'fetch',
    'only --no-tags --no-write-fetch-head <url> <branch>:refs/sdd-agent/…',
  );
}

/**
 * WP31: in a worktree only what the bot's git needs. Refs, settings and stashes are shared with the clone, so
 * a command not listed here (`update-ref`, `config`, `remote`, `stash`, `branch -D`, `reset --hard`, `clean`,
 * `checkout`, `worktree …`) never runs there.
 */
function checkInWorktree(command: string, rest: readonly string[]): void {
  switch (command) {
    case 'status':
    case 'diff':
    case 'rev-parse':
      return;
    case 'add':
      // WG6: everything git doesn't ignore; never `--force`, which would stage the env file.
      if (rest.length === 1 && rest[0] === '-A') return;
      break;
    case 'commit':
      // Unsigned (WGW5): no `-S`, no other option.
      if (rest.length === 2 && rest[0] === '-m') return;
      break;
    case 'switch':
      // WG9: the run's branch, created at the first commit; never `-C` (it resets a branch).
      if (rest.length === 2 && rest[0] === '-c' && !rest[1].startsWith('-'))
        return;
      break;
    case 'branch':
      if (rest.length === 1 && rest[0] === '--show-current') return;
      break;
    case 'push':
      return checkPush(rest);
  }
  throw new GitRefusedError(command, 'not a command for a worktree');
}

/** WGW7: `push <url> <branch>:refs/heads/<branch>`: no option, never forced (`+`), never a delete (`:dst`). */
function checkPush(rest: readonly string[]): void {
  if (
    rest.length === 2 &&
    isRemoteUrl(rest[0]) &&
    /^[^+:*-][^:*]*:refs\/heads\/[^:*]+$/.test(rest[1])
  )
    return;
  throw new GitRefusedError(
    'push',
    'only <url> <branch>:refs/heads/<branch> (no option, no +, no delete)',
  );
}

/** A remote, never a local path such as the developer's clone. */
function isRemoteUrl(url: string): boolean {
  return /^(https?|file):\/\//.test(url);
}

function realPath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}
