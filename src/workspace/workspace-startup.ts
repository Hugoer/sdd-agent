// Spec 8 (WGW15, WG13, plan WP22): the workspace's startup checks. The app refuses to start with one line naming the
// setting; nothing is created before they pass but the worktrees folder, then the bot's ignore file (WP20).
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  accessSync,
  constants,
  existsSync,
  mkdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import type { Env } from '../config/env.schema.js';
import { writeIgnoreFile } from './env-file.js';
import { BOT_IGNORE_FILE, GitError, GitRunner } from './git-runner.js';
import { WorktreesService } from './worktrees.service.js';

/** Startup failed: main.ts prints the message alone and exits with code 1, like GitHubStartupError. */
export class WorkspaceStartupError extends Error {
  override readonly name = 'WorkspaceStartupError';
}

/** WGW15: the first git that lets the bot turn off global settings (`GIT_CONFIG_GLOBAL`, WGW5). */
const MIN_GIT: readonly [number, number] = [2, 32];

/** `git version 2.50.1 (Apple Git-155)` → [2, 50, 1]; null when it isn't one. */
export function gitVersionOf(output: string): number[] | null {
  const match = /git version (\d+)\.(\d+)(?:\.(\d+))?/.exec(output);
  return match ? match.slice(1).map((part) => Number(part ?? 0)) : null;
}

/** A GitHub remote's `owner/name` (HTTPS or SSH form), lowercase; null for any other URL. */
export function repoOfRemote(url: string): string | null {
  const match =
    /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(
      url.trim(),
    );
  return match ? match[1].toLowerCase() : null;
}

export interface GitSetting {
  /** As `git config` prints it: section and key lowercase, the subsection as written. */
  key: string;
  /** Undefined for a key written without a value. */
  value: string | undefined;
}

/** `git config --null --get-regexp`: `key\nvalue\0`, or `key\0` for a key without a value. */
export function parseSettings(output: string): GitSetting[] {
  return output
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const newline = entry.indexOf('\n');
      return newline === -1
        ? { key: entry, value: undefined }
        : { key: entry.slice(0, newline), value: entry.slice(newline + 1) };
    });
}

/**
 * WG13, WP22: a setting of the clone that would reroute the bot's fetch or push: a URL rewrite whose value is a
 * prefix of the push URL, any extra header for it (scoped to GitHub or not), certificate checks off for it.
 * The setting's name, never its value (an extra header may hold a token); null when there is none.
 */
export function reroutingSetting(
  settings: readonly GitSetting[],
  pushUrl: string,
): string | null {
  const url = pushUrl.toLowerCase();
  const forGitHub = (sub: string) =>
    sub === '' || url.startsWith(sub.toLowerCase().replace(/\/+$/, ''));
  for (const { key, value } of settings) {
    const first = key.indexOf('.');
    const last = key.lastIndexOf('.');
    if (first === -1) continue;
    const section = key.slice(0, first);
    const name = key.slice(last + 1);
    const sub = last > first ? key.slice(first + 1, last) : '';
    if (
      section === 'url' &&
      (name === 'insteadof' || name === 'pushinsteadof') &&
      value &&
      url.startsWith(value.toLowerCase())
    )
      return key;
    if (section === 'http' && name === 'extraheader' && forGitHub(sub))
      return key;
    if (
      section === 'http' &&
      name === 'sslverify' &&
      value !== undefined &&
      ['false', 'no', 'off', '0', ''].includes(value.trim().toLowerCase()) &&
      forGitHub(sub)
    )
      return key;
  }
  return null;
}

/** The real path of a folder that may not exist yet: its deepest existing parent's, then the rest. */
function realPathOfFuture(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path
      ? path
      : join(realPathOfFuture(parent), basename(path));
  }
}

/** The git working tree a folder is in (a `.git` in it or above it), or null. */
function enclosingWorkingTree(path: string): string | null {
  for (let dir = path; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return null;
  }
}

const inside = (path: string, folder: string) =>
  path === folder || path.startsWith(folder + sep);

@Injectable()
export class WorkspaceStartup implements OnModuleInit {
  private readonly logger = new Logger(WorkspaceStartup.name);
  private readonly repo: string;
  private readonly clone: string;
  private readonly worktreesPath: string;
  private readonly envFile: string;
  private readonly envFileName: string;

  constructor(
    config: ConfigService<Env, true>,
    private readonly git: GitRunner,
    private readonly worktrees: WorktreesService,
  ) {
    this.repo = config.get('TARGET_REPO', { infer: true });
    this.clone = config.get('WORKSPACE_REPO_PATH', { infer: true });
    this.worktreesPath = config.get('WORKSPACE_WORKTREES_PATH', {
      infer: true,
    });
    this.envFile = config.get('WORKSPACE_ENV_FILE', { infer: true });
    this.envFileName = config.get('WORKSPACE_ENV_FILE_NAME', { infer: true });
  }

  async onModuleInit(): Promise<void> {
    const version = await this.checkGit();
    const clone = await this.checkClone();
    const worktrees = this.checkWorktreesFolder(clone);
    this.checkEnvFile(clone, worktrees);
    await writeIgnoreFile(join(worktrees, BOT_IGNORE_FILE), this.envFileName);
    const kept = await this.worktrees.kept();
    this.logger.log(
      `workspace: git ${version} · clone ${this.clone} (${this.repo}) · worktrees ${this.worktreesPath} · kept: ${kept.length > 0 ? kept.join(', ') : 'none'}`,
    );
  }

  private async checkGit(): Promise<string> {
    let output: string;
    try {
      output = (await this.git.run('none', ['--version'])).stdout;
    } catch {
      throw new WorkspaceStartupError(
        "git isn't installed or isn't on PATH: the bot runs it for every workspace step",
      );
    }
    const version = gitVersionOf(output);
    if (
      !version ||
      version[0] < MIN_GIT[0] ||
      (version[0] === MIN_GIT[0] && version[1] < MIN_GIT[1])
    )
      throw new WorkspaceStartupError(
        `git ${output.trim()} is too old: the bot needs git ${MIN_GIT.join('.')} or newer (WORKSPACE_REPO_PATH's clone is used with GIT_CONFIG_GLOBAL)`,
      );
    return version.join('.');
  }

  /** A working tree, not bare, with TARGET_REPO among its remotes, and none of WG13's rerouting settings. */
  private async checkClone(): Promise<string> {
    const named = `WORKSPACE_REPO_PATH (${this.clone})`;
    if (
      !statSync(join(this.clone, '.git'), {
        throwIfNoEntry: false,
      })?.isDirectory()
    )
      throw new WorkspaceStartupError(
        `${named} isn't a git working tree: it has no .git folder`,
      );
    const settings = await this.cloneSettings();
    const bare = settings.find(({ key }) => key === 'core.bare')?.value;
    if (
      bare !== undefined &&
      ['true', 'yes', 'on', '1'].includes(bare.toLowerCase())
    )
      throw new WorkspaceStartupError(
        `${named} is a bare repository: the bot needs a clone with a working tree`,
      );
    const remotes = settings
      .filter(({ key }) => /^remote\..+\.url$/.test(key))
      .map(({ value }) => repoOfRemote(value ?? ''));
    if (!remotes.includes(this.repo.toLowerCase()))
      throw new WorkspaceStartupError(
        `${named}: none of its remotes is TARGET_REPO (${this.repo}); is it the clone of the right repo?`,
      );
    const setting = reroutingSetting(
      settings,
      `https://github.com/${this.repo}.git`,
    );
    if (setting)
      throw new WorkspaceStartupError(
        `${named} has the git setting \`${setting}\`, which would reroute the bot's fetch or push (WG13): remove it from the clone's .git/config, or use another clone`,
      );
    return realpathSync(this.clone);
  }

  /** Every setting the checks read, in one git call (the clone's own, includes followed; WGW5's isolation). */
  private async cloneSettings(): Promise<GitSetting[]> {
    try {
      const { stdout } = await this.git.run('clone', [
        'config',
        '--null',
        '--get-regexp',
        '^(core\\.bare|remote\\..*\\.url|url\\..*|http\\..*)$',
      ]);
      return parseSettings(stdout);
    } catch (error) {
      // Exit code 1: no setting matched (a clone with no remote).
      if (error instanceof GitError && error.exitCode === 1) return [];
      throw new WorkspaceStartupError(
        `WORKSPACE_REPO_PATH (${this.clone}): git can't read the clone's settings (${error instanceof Error ? error.message : String(error)})`,
      );
    }
  }

  /** Outside the clone and outside any working tree (checked before it is made), then created when missing. */
  private checkWorktreesFolder(clone: string): string {
    const named = `WORKSPACE_WORKTREES_PATH (${this.worktreesPath})`;
    const real = realPathOfFuture(this.worktreesPath);
    if (inside(real, clone))
      throw new WorkspaceStartupError(
        `${named} is inside the clone (WORKSPACE_REPO_PATH): put it next to the clone, outside every repo`,
      );
    const tree = enclosingWorkingTree(real);
    if (tree)
      throw new WorkspaceStartupError(
        `${named} is inside the git working tree ${tree}: put it outside every repo`,
      );
    mkdirSync(this.worktreesPath, { recursive: true });
    return realpathSync(this.worktreesPath);
  }

  /** When set: a readable file, outside the clone and the worktrees folder (WG6). */
  private checkEnvFile(clone: string, worktrees: string): void {
    if (this.envFile === '') return;
    const named = `WORKSPACE_ENV_FILE (${this.envFile})`;
    try {
      if (!statSync(this.envFile).isFile()) throw new Error('not a file');
      accessSync(this.envFile, constants.R_OK);
    } catch {
      throw new WorkspaceStartupError(`${named} isn't a readable file`);
    }
    const real = realpathSync(this.envFile);
    if (inside(real, clone) || inside(real, worktrees))
      throw new WorkspaceStartupError(
        `${named} is inside the clone or the worktrees folder: keep it outside both (e.g. ~/.config/sdd-agent/)`,
      );
  }
}
