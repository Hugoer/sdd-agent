// Spec 8 (WG4–WG7, WGW4, WGW7, WGW9, WGW10): the run's worktree, prepared for the Coder, and spec 9's surface:
// the branch's name, a commit and a push as the bot, a command in the worktree.
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { basename, join } from 'node:path';
import type { Env } from '../config/env.schema.js';
import {
  REPO_PROVIDER,
  type RepoProvider,
} from '../contracts/repo-provider.js';
import { WorkspaceError } from '../contracts/workspace-error.js';
import { MIN_OWN_SECRET_LENGTH } from '../secret-scan/secret-patterns.js';
import { SecretScanner } from '../secret-scan/secret-scanner.js';
import { branchName, checkBranchName, folderName } from './branch-name.js';
import { copyEnvFile, readEnvFile, type EnvValue } from './env-file.js';
import { GitRunner, pushFailure } from './git-runner.js';
import {
  parseSetupCommand,
  SetupCommandRunner,
  type SetupResult,
} from './setup-command.js';
import {
  hasChanges,
  WorktreesService,
  type FolderChanges,
} from './worktrees.service.js';

/** Test seam (as `GITHUB_CLIENT_OPTIONS`): a shorter time limit for the setup command. Production provides none. */
export const WORKSPACE_GIT_OPTIONS = Symbol('WORKSPACE_GIT_OPTIONS');
export interface WorkspaceGitOptions {
  setupTimeLimitMs?: number;
}

/** The bot's own folder in `WORKSPACE_WORKTREES_PATH`: WP34's records of a running setup command. */
export const BOT_FOLDER = '.sdd-agent';

/** Which run's worktree: the issue's number and the run's. */
export interface PrepareJob {
  issue: number;
  run: number;
}

export interface PrepareTimings {
  fetchMs: number;
  worktreeMs: number;
  /** Null when no setup command is configured. */
  setupMs: number | null;
}

interface Prepared {
  /** The folder's path, and its name (`42-run-2`). */
  folder: string;
  name: string;
  baseBranch: string;
  baseCommit: string;
  /** The env file was copied into the worktree. */
  envFile: boolean;
  timings: PrepareTimings;
  setup: SetupResult | null;
}

export type PrepareResult =
  /** WG3: the run's folder holds uncommitted changes; nothing was touched. */
  | { outcome: 'dirty'; folder: string; name: string; changes: FolderChanges }
  | ({ outcome: 'ready' } & Prepared)
  /** WGW9: the setup command failed or ran out of time. */
  | ({ outcome: 'setup-failed'; setup: SetupResult } & Prepared)
  /** WGW9: it changed files in the worktree. */
  | ({ outcome: 'setup-changed'; changes: FolderChanges } & Prepared);

@Injectable()
export class WorkspaceService {
  private readonly logger = new Logger(WorkspaceService.name);
  private readonly base: string;
  private readonly worktreesPath: string;
  private readonly setupCommand: string;
  private readonly envFile: string;
  private readonly envFileName: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly git: GitRunner,
    private readonly worktrees: WorktreesService,
    private readonly setup: SetupCommandRunner,
    @Inject(REPO_PROVIDER) private readonly repos: RepoProvider,
    private readonly scanner: SecretScanner,
    @Optional()
    @Inject(WORKSPACE_GIT_OPTIONS)
    private readonly options: WorkspaceGitOptions = {},
  ) {
    this.base = config.get('TARGET_BASE_BRANCH', { infer: true });
    this.worktreesPath = config.get('WORKSPACE_WORKTREES_PATH', {
      infer: true,
    });
    this.setupCommand = config.get('WORKSPACE_SETUP_COMMAND', { infer: true });
    this.envFile = config.get('WORKSPACE_ENV_FILE', { infer: true });
    this.envFileName = config.get('WORKSPACE_ENV_FILE_NAME', { infer: true });
  }

  /**
   * WGW10, then WG5: a setup command an earlier app left running is stopped first (WP34); the run's folder
   * (changes → `dirty`; clean → removed and made again; not a worktree → `workspace-folder`); the fetch with a
   * fresh token (WGW4, WGW6); the worktree at the fetched commit; the env file's copy (WG6); the setup command
   * (WGW9); the check that it changed nothing. The folder stays for the job's end (WGW19).
   */
  async prepare(job: PrepareJob): Promise<PrepareResult> {
    const name = folderName(job.issue, job.run);
    const folder = this.worktrees.folderPath(name);
    const label = `#${job.issue} run ${job.run}`;
    await this.setup.killLeftover(this.setupRecord(name));

    const state = await this.worktrees.state(folder);
    if (state.kind === 'changed')
      return { outcome: 'dirty', folder, name, changes: state.changes };
    if (state.kind === 'not-a-worktree')
      throw new WorkspaceError(
        'workspace-folder',
        `the folder \`${name}\` in \`WORKSPACE_WORKTREES_PATH\` isn't one of the clone's worktrees, so the bot didn't touch it; move it away`,
      );
    if (state.kind === 'missing') await this.worktrees.clearEntry(folder);
    if (state.kind === 'clean' && !(await this.worktrees.remove(folder)))
      throw new Error(`git refused to remove the clean worktree ${name}`);

    let started = Date.now();
    const credentials = await this.repos.getPushCredentials();
    const baseCommit = await this.git.fetchBase(
      credentials.remoteUrl,
      credentials.token,
      this.base,
    );
    const fetchMs = Date.now() - started;
    this.logger.log(
      `${label}: fetched ${this.base} at ${baseCommit.slice(0, 7)} (${formatDuration(fetchMs)})`,
    );

    started = Date.now();
    await this.worktrees.create(folder, baseCommit);
    const worktreeMs = Date.now() - started;

    let envValues: EnvValue[] = [];
    if (this.envFile !== '') {
      envValues = await readEnvFile(this.envFile);
      await copyEnvFile(this.envFile, folder, this.envFileName);
    }
    const prepared = (setup: SetupResult | null): Prepared => ({
      folder,
      name,
      baseBranch: this.base,
      baseCommit,
      envFile: this.envFile !== '',
      timings: { fetchMs, worktreeMs, setupMs: setup?.ms ?? null },
      setup,
    });

    let setup: SetupResult | null = null;
    if (parseSetupCommand(this.setupCommand)) {
      setup = await this.setup.run(folder, {
        command: this.setupCommand,
        record: this.setupRecord(name),
        envValues,
        timeLimitMs: this.options.setupTimeLimitMs,
      });
      if (setup.timedOut || setup.exitCode !== 0)
        return { outcome: 'setup-failed', ...prepared(setup), setup };
    }

    const changes = await this.worktrees.changes(folder);
    if (hasChanges(changes))
      return { outcome: 'setup-changed', ...prepared(setup), changes };
    this.logger.log(
      `${label}: worktree ${name} ready${setup ? ` (setup ${formatDuration(setup.ms)})` : ''}`,
    );
    return { outcome: 'ready', ...prepared(setup) };
  }

  /** WG9: `agent/<issue>-run-<n>-<slug>`, from the issue's title at the first commit. */
  branchName(issue: number, run: number, title: string): string {
    return branchName(issue, run, title);
  }

  /**
   * WG9, WG6, WGW5: everything in the folder git doesn't ignore, committed as the bot (spec 3's identity),
   * unsigned; the first commit creates the run's branch. A commit that would hold the env file (a `.gitignore`
   * that un-ignores its name) is refused and nothing is committed. Returns the commit's SHA.
   */
  async commit(
    folder: string,
    { branch, message }: { branch: string; message: string },
  ): Promise<string> {
    const place = { worktree: folder };
    const current = (
      await this.git.run(place, ['branch', '--show-current'])
    ).stdout.trim();
    if (current === '') {
      await checkBranchName(this.git, branch);
      await this.git.run(place, ['switch', '-c', branch]);
    } else if (current !== branch)
      throw new Error(`the worktree is on ${current}, not on ${branch}`);
    await this.git.run(place, ['add', '-A']);
    const { stdout: staged } = await this.git.run(place, [
      'diff',
      '--cached',
      '--name-only',
      '-z',
    ]);
    if (staged.split('\0').includes(this.envFileName))
      throw new WorkspaceError(
        'workspace-env-file',
        `the commit would hold the env file \`${this.envFileName}\` (the repo's \`.gitignore\` doesn't ignore it), so the bot didn't commit`,
      );
    const { authorName, authorEmail } = await this.repos.getPushCredentials();
    await this.git.run(place, ['commit', '-m', message], {
      identity: { name: authorName, email: authorEmail },
    });
    return (await this.git.run(place, ['rev-parse', 'HEAD'])).stdout.trim();
  }

  /**
   * WGW7: only `agent/*` and `smoke/*`, never the base branch, never forced; the change's added lines scanned
   * first with spec 4's scanner and the env file's values (a find names the kinds, never a value). Then
   * `git push <url> <branch>:refs/heads/<branch>` with a fresh token. Returns the pushed commit.
   */
  async push(
    folder: string,
    { branch, baseCommit }: { branch: string; baseCommit: string },
  ): Promise<string> {
    if (!/^(agent|smoke)\//.test(branch) || branch === this.base)
      throw new WorkspaceError(
        'workspace-push',
        `the bot pushes only \`agent/\` and \`smoke/\` branches and never \`${this.base}\`, so it didn't push \`${branch}\``,
      );
    await checkBranchName(this.git, branch);
    const place = { worktree: folder };
    const { stdout: diff } = await this.git.run(place, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--unified=0',
      `${baseCommit}...${branch}`,
    ]);
    const kinds = await this.secretKinds(addedLines(diff));
    if (kinds.length > 0)
      throw new WorkspaceError('workspace-push', secretRefusal(kinds));
    const credentials = await this.repos.getPushCredentials();
    try {
      await this.git.run(
        place,
        ['push', credentials.remoteUrl, `${branch}:refs/heads/${branch}`],
        { token: credentials.token },
      );
    } catch (error) {
      throw pushFailure(error, branch);
    }
    return (await this.git.run(place, ['rev-parse', branch])).stdout.trim();
  }

  /** Spec 9's commands (lint, tests) in the run's worktree: WGW8's environment, the env file's values blanked. */
  async runCommand(
    folder: string,
    program: string,
    args: readonly string[],
  ): Promise<SetupResult> {
    return this.setup.runProgram(folder, {
      program,
      args,
      command: [program, ...args].join(' '),
      record: this.setupRecord(basename(folder)),
      envValues: await this.envValues(),
      timeLimitMs: this.options.setupTimeLimitMs,
    });
  }

  /** The kinds of secret in the text: spec 4's scanner, then each env file value found (by its name). */
  private async secretKinds(text: string): Promise<string[]> {
    const kinds = new Set<string>(
      this.scanner.scan(text).map(({ kind }) => kind),
    );
    for (const { name, value } of await this.envValues())
      if (value.length >= MIN_OWN_SECRET_LENGTH && text.includes(value))
        kinds.add(`the env file's ${name}`);
    return [...kinds];
  }

  private async envValues(): Promise<EnvValue[]> {
    return this.envFile === '' ? [] : readEnvFile(this.envFile);
  }

  /** WP34: where a running setup command of this folder is recorded. */
  private setupRecord(name: string): string {
    return join(this.worktreesPath, BOT_FOLDER, `${name}.setup`);
  }
}

/** A unified diff's added lines (inside hunks only: a `+++` header is never content). */
export function addedLines(diff: string): string {
  const added: string[] = [];
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    else if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+')) added.push(line.slice(1));
  }
  return added.join('\n');
}

/** WGW7: the push's refusal names the kinds found, never a value. */
export function secretRefusal(kinds: readonly string[]): string {
  return `the change holds what looks like a secret (${kinds.join(', ')}), so the bot didn't push it`;
}

/** The log's durations: `0.8 s`, `23 s`, `14 min 3 s`. */
export function formatDuration(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}
