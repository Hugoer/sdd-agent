// `npm run workspace:smoke` (spec 8, WG7, WGW22, plan WP26): every git step of the bot once on TARGET_REPO, as the
// bot, with what only GitHub answers (the token header, the App as author). The steps, with their dependencies
// passed in so the unit test runs them on fakes.
import { join } from 'node:path';
import type { RepoProvider } from '../../contracts/repo-provider.js';
import type { GitRunner } from '../git-runner.js';
import type { WorkspaceLeaseService } from '../workspace-lease.service.js';
import type { WorkspaceService } from '../workspace.service.js';
import type { WorktreesService } from '../worktrees.service.js';

/** WGW22: the smoke pushes a `smoke/` branch, never another. */
export function isSmokeBranch(branch: string): boolean {
  return /^smoke\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(branch);
}

/** `20261129-101010` (UTC): the branch's, the folder's and the file's name. */
export function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
}

/** The developer's clone as the smoke compares it before and after (WP26: read outside the bot's runner). */
export interface CloneSnapshot {
  status: string;
  branch: string;
  origin: string;
  config: string;
  hooks: string;
}

export interface SmokeDeps {
  git: Pick<GitRunner, 'fetchBase'>;
  worktrees: Pick<WorktreesService, 'folderPath' | 'create' | 'remove'>;
  workspace: Pick<WorkspaceService, 'commit' | 'push'>;
  lease: Pick<WorkspaceLeaseService, 'hold'>;
  repos: Pick<RepoProvider, 'getPushCredentials'>;
  /** Status, branch, `origin/*`, `.git/config` and hooks of the developer's clone. */
  cloneSnapshot(): Promise<CloneSnapshot>;
  /** `git config --global user.name` with the developer's own environment (the runner hides it by design). */
  globalUserName(): Promise<string | null>;
  /** Every `extraheader` setting in the clone's or the worktree's git settings, by name. */
  extraHeaders(folder: string): Promise<string[]>;
  writeFile(path: string, content: string): Promise<void>;
}

export interface SmokeOptions {
  /** `--branch`; default `smoke/workspace-<stamp>`. */
  branch?: string;
  base: string;
  repo: string;
  clone: string;
  now: Date;
  /** WP26: a random id for the workspace lease (the smoke has no event). */
  holderId: string;
}

/** Runs the steps in order; one `PASS`/`FAIL` line each. True when every check passed. */
export async function runWorkspaceSmoke(
  deps: SmokeDeps,
  options: SmokeOptions,
  print: (line: string) => void,
): Promise<boolean> {
  const stamp = utcStamp(options.now);
  const branch = options.branch ?? `smoke/workspace-${stamp}`;
  if (!isSmokeBranch(branch)) {
    print(
      `FAIL branch: ${branch} isn't a smoke/ branch; the smoke never pushes another (WGW22)`,
    );
    return false;
  }
  print(`PASS branch: ${branch}`);

  const hold = await deps.lease.hold({
    eventId: options.holderId,
    taskId: null,
  });
  if (!hold) {
    print(
      'FAIL workspace lease: a coding job holds the workspace; stop the app first, or wait until its job ends',
    );
    return false;
  }
  print('PASS workspace lease: taken');

  const name = `smoke-${stamp}`;
  let folder: string | null = null;
  let step = 'before';
  let ok = true;
  let pushed = '';
  const check = (passed: boolean, what: string, detail: string) => {
    print(`${passed ? 'PASS' : 'FAIL'} ${what}: ${detail}`);
    if (!passed) ok = false;
  };
  try {
    const before = await deps.cloneSnapshot();
    const userName = await deps.globalUserName();

    step = 'fetch';
    const { remoteUrl, token, authorName } =
      await deps.repos.getPushCredentials();
    const baseCommit = await deps.git.fetchBase(remoteUrl, token, options.base);
    print(
      `PASS fetch: ${options.base} at ${baseCommit.slice(0, 7)}, into the hidden ref`,
    );

    step = 'worktree';
    const target = deps.worktrees.folderPath(name);
    await deps.worktrees.create(target, baseCommit);
    folder = target;
    print(`PASS worktree: ${name} at ${baseCommit.slice(0, 7)}`);

    step = 'commit';
    await deps.writeFile(
      join(target, '.sdd-agent-smoke', `${stamp}.md`),
      `sdd-agent workspace smoke, ${options.now.toISOString()}\n`,
    );
    const sha = await deps.workspace.commit(target, {
      branch,
      message: `sdd-agent workspace smoke ${stamp}`,
    });
    print(`PASS commit: ${sha.slice(0, 7)} on ${branch}, as ${authorName}`);

    step = 'push';
    pushed = await deps.workspace.push(target, { branch, baseCommit });
    print(
      `PASS push: ${branch} at ${pushed.slice(0, 7)}, with its own fresh token`,
    );

    step = 'checks';
    const headers = await deps.extraHeaders(target);
    check(
      headers.length === 0,
      'no extraheader',
      headers.length === 0
        ? 'in the clone and the worktree'
        : `found ${headers.join(', ')}`,
    );
    const after = await deps.cloneSnapshot();
    const changed = (Object.keys(before) as (keyof CloneSnapshot)[]).filter(
      (key) => before[key] !== after[key],
    );
    check(
      changed.length === 0,
      'your clone unchanged',
      changed.length === 0
        ? 'status, branch, origin/*, .git/config, hooks'
        : `changed: ${changed.join(', ')}`,
    );
    const userNameAfter = await deps.globalUserName();
    check(
      userNameAfter === userName,
      'global user.name unchanged',
      userName ?? '(not set)',
    );
  } catch (error) {
    print(
      `FAIL ${step}: ${error instanceof Error ? error.message : String(error)}`,
    );
    ok = false;
  } finally {
    if (folder !== null) {
      try {
        check(
          await deps.worktrees.remove(folder),
          'worktree removed',
          `${name} (the branch stays in your clone)`,
        );
      } catch (error) {
        check(
          false,
          'worktree removed',
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    await hold.release();
    print('PASS workspace lease: released');
  }
  if (pushed) {
    print(`Commit: https://github.com/${options.repo}/commit/${pushed}`);
    print(
      'To delete the smoke branch (the bot never deletes branches), in your clone:',
    );
    print(`  git -C ${options.clone} branch -D ${branch}`);
    print(`  git -C ${options.clone} push origin --delete ${branch}`);
  }
  return ok;
}
