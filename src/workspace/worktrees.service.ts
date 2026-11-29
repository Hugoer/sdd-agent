// Spec 8 (WG4, WGW10, WGW19, plan WP36): the bot's worktrees, one per run, in `WORKSPACE_WORKTREES_PATH`. Created
// detached at the fetched commit, removed only when nothing is uncommitted (never `--force`), never pruned globally.
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Env } from '../config/env.schema.js';
import { GitError, GitRunner } from './git-runner.js';

/** What `git status` shows in a worktree with the bot's ignore file (WG3's comment lists both). */
export interface FolderChanges {
  /** Tracked files changed, deleted or renamed. */
  changed: string[];
  /** Files git doesn't track and nothing ignores. */
  added: string[];
}

/** WGW10: what the run's folder is before a pass touches it. */
export type FolderState =
  | { kind: 'none' }
  /** Registered with the clone, but the folder is gone (a person's `rm -rf`). */
  | { kind: 'missing' }
  /** A folder of the run's name that isn't one of the clone's worktrees: the bot never touches it. */
  | { kind: 'not-a-worktree' }
  | { kind: 'clean' }
  | { kind: 'changed'; changes: FolderChanges };

export function hasChanges(changes: FolderChanges): boolean {
  return changes.changed.length > 0 || changes.added.length > 0;
}

/** `git status --porcelain=v1 -z`: `XY path`, renames and copies followed by their original path. */
export function parseStatus(output: string): FolderChanges {
  const changes: FolderChanges = { changed: [], added: [] };
  const fields = output.split('\0');
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (field.length < 4) continue;
    const xy = field.slice(0, 2);
    const path = field.slice(3);
    if (xy === '??') changes.added.push(path);
    else {
      changes.changed.push(path);
      if (xy[0] === 'R' || xy[0] === 'C') i++; // the original path
    }
  }
  return changes;
}

/** `git worktree list --porcelain`: every worktree's path, and whether git marks it prunable (folder gone). */
export function parseWorktreeList(
  output: string,
): { path: string; prunable: boolean }[] {
  return output
    .split('\n\n')
    .map((block) => block.split('\n'))
    .filter((lines) => lines[0]?.startsWith('worktree '))
    .map((lines) => ({
      path: lines[0].slice('worktree '.length),
      prunable: lines.some((line) => line.startsWith('prunable')),
    }));
}

@Injectable()
export class WorktreesService {
  private readonly worktrees: string;

  constructor(
    private readonly git: GitRunner,
    config: ConfigService<Env, true>,
  ) {
    this.worktrees = config.get('WORKSPACE_WORKTREES_PATH', { infer: true });
  }

  /** The run folder's path, under the worktrees folder's real path (macOS: `/var` is `/private/var`). */
  folderPath(name: string): string {
    return join(realpathSync(this.worktrees), name);
  }

  async state(folder: string): Promise<FolderState> {
    const registered = await this.isRegistered(folder);
    if (!existsSync(folder))
      return registered ? { kind: 'missing' } : { kind: 'none' };
    if (!registered) return { kind: 'not-a-worktree' };
    const changes = await this.changes(folder);
    return hasChanges(changes)
      ? { kind: 'changed', changes }
      : { kind: 'clean' };
  }

  /** `status` with the bot's ignore file (the runner passes it): the env file's copy never counts. */
  async changes(folder: string): Promise<FolderChanges> {
    const { stdout } = await this.git.run({ worktree: folder }, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
    ]);
    return parseStatus(stdout);
  }

  /** Detached at the fetched commit: no branch until the Coder's first commit (WG4, WG9). */
  async create(folder: string, commit: string): Promise<void> {
    await this.git.run('clone', [
      'worktree',
      'add',
      '--detach',
      folder,
      commit,
    ]);
  }

  /** WP36: a missing folder's own entry only; the developer's other missing worktrees stay registered. */
  async clearEntry(folder: string): Promise<void> {
    await this.git.run('clone', ['worktree', 'remove', folder]);
  }

  /**
   * WG4: removed only when nothing is uncommitted; git refuses otherwise (never `--force`). Its ignored files
   * (`node_modules`, the env file's copy) go with it. False when git refused: the folder is kept.
   */
  async remove(folder: string): Promise<boolean> {
    try {
      await this.git.run('clone', ['worktree', 'remove', folder]);
      return true;
    } catch (error) {
      if (error instanceof GitError) return false;
      throw error;
    }
  }

  /** The bot's worktrees still on disk, by name (the startup line; a person's to look at and remove). */
  async kept(): Promise<string[]> {
    const root = realpathSync(this.worktrees);
    return (await this.list())
      .filter(({ path, prunable }) => !prunable && dirname(path) === root)
      .map(({ path }) => basename(path))
      .sort();
  }

  private async isRegistered(folder: string): Promise<boolean> {
    return (await this.list()).some(({ path }) => path === folder);
  }

  /** The clone's worktrees, by real path (a missing one: its folder's real parent and its name). */
  private async list(): Promise<{ path: string; prunable: boolean }[]> {
    const { stdout } = await this.git.run('clone', [
      'worktree',
      'list',
      '--porcelain',
    ]);
    return parseWorktreeList(stdout).map(({ path, prunable }) => ({
      path: realOrParentReal(path),
      prunable,
    }));
  }
}

function realOrParentReal(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    try {
      return join(realpathSync(dirname(path)), basename(path));
    } catch {
      return path;
    }
  }
}
