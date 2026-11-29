// Spec 8 (plan WP23): the tests' own git, outside the bot's runner, to build, look at and reset the git fixture.
// Isolated like the bot's, so a developer's global settings (`commit.gpgsign`, a hook, a global ignore file)
// can't break it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { BOT_IGNORE_FILE } from '../src/workspace/git-runner.js';
import { parseWorktreeList } from '../src/workspace/worktrees.service.js';
import {
  TEST_CLONE,
  TEST_GIT_REMOTE,
  TEST_WORKSPACE_ROOT,
  TEST_WORKTREES,
} from './test-env.js';

export const FIXTURE_IDENTITY = {
  GIT_AUTHOR_NAME: 'Test Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_NAME: 'Test Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
};

/** Runs git for a test; its output, trimmed. */
export function fixtureGit(args: string[], cwd?: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH ?? '',
      // No developer file reaches it: no global config, and HOME holds no `.config/git/ignore` or attributes.
      HOME: TEST_WORKSPACE_ROOT,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      ...FIXTURE_IDENTITY,
    },
  }).trim();
}

const CLONE_GIT = join(TEST_CLONE, '.git');

/**
 * Any ref file under a refs folder but `main` (new refs are loose files; nothing packs them here). Files, not
 * folders: git leaves a deleted ref's empty folders behind (`refs/sdd-agent/`).
 */
function refsBesidesMain(refs: string): boolean {
  if (!existsSync(refs)) return false;
  return readdirSync(refs, { recursive: true, withFileTypes: true }).some(
    (entry) =>
      entry.isFile() && !(entry.parentPath === refs && entry.name === 'main'),
  );
}

/**
 * Per test (plan WP23): the fixture as `global-setup` left it, since suites reuse issue numbers and a kept
 * `7-run-1` would stop the next suite's job. Every worktree of the clone removed (`--force`: test-only), the
 * worktrees folder emptied but for the bot's ignore file, the branches but `main` and the hidden refs deleted, the
 * clone back on `main`. No git call when nothing changed.
 */
export function resetGitFixture(): void {
  const offMain =
    readFileSync(join(CLONE_GIT, 'HEAD'), 'utf8').trim() !==
    'ref: refs/heads/main';
  const leftovers = readdirSync(TEST_WORKTREES).filter(
    (name) => name !== BOT_IGNORE_FILE,
  );
  const dirty =
    offMain ||
    leftovers.length > 0 ||
    existsSync(join(CLONE_GIT, 'worktrees')) ||
    refsBesidesMain(join(CLONE_GIT, 'refs', 'sdd-agent')) ||
    refsBesidesMain(join(CLONE_GIT, 'refs', 'heads')) ||
    refsBesidesMain(join(TEST_GIT_REMOTE, 'refs', 'heads'));
  if (!dirty) return;

  if (offMain) {
    fixtureGit(['checkout', '-q', '-f', 'main'], TEST_CLONE);
    fixtureGit(['clean', '-q', '-fd'], TEST_CLONE);
  }
  const [, ...worktrees] = parseWorktreeList(
    fixtureGit(['worktree', 'list', '--porcelain'], TEST_CLONE),
  );
  for (const { path } of worktrees)
    fixtureGit(['worktree', 'remove', '--force', '--force', path], TEST_CLONE);
  fixtureGit(['worktree', 'prune'], TEST_CLONE);
  for (const name of leftovers)
    rmSync(join(TEST_WORKTREES, name), { recursive: true, force: true });
  deleteRefs(TEST_CLONE, ['refs/heads/', 'refs/sdd-agent/']);
  deleteRefs(TEST_GIT_REMOTE, ['refs/heads/']);
}

function deleteRefs(repo: string, prefixes: string[]): void {
  const refs = fixtureGit(
    ['for-each-ref', '--format=%(refname)', ...prefixes],
    repo,
  ).split('\n');
  for (const ref of refs)
    if (ref && ref !== 'refs/heads/main')
      fixtureGit(['update-ref', '-d', ref], repo);
}
