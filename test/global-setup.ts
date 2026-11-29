import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixtureGit as git } from './git-fixture.js';
import {
  TEST_CLONE,
  TEST_GIT_REMOTE,
  TEST_WORKSPACE_ROOT,
  TEST_WORKTREES,
  testEnv,
} from './test-env.js';

export function setup(): void {
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    env: { ...process.env, DATABASE_URL: testEnv.DATABASE_URL },
    stdio: 'pipe',
  });
  buildGitFixture();
}

/**
 * Spec 8 (plan WP23): a bare remote with one commit on `main`, a clone of it whose `origin` names TARGET_REPO on
 * GitHub (the bot fetches the URL `getPushCredentials` gives, never `origin`), and the worktrees folder. Fresh per
 * run.
 */
function buildGitFixture(): void {
  rmSync(TEST_WORKSPACE_ROOT, { recursive: true, force: true });
  const seed = join(TEST_WORKSPACE_ROOT, 'seed');
  mkdirSync(seed, { recursive: true });
  git(['init', '-q', '-b', 'main', seed]);
  writeFileSync(join(seed, 'README.md'), '# Test repo\n');
  writeFileSync(join(seed, '.gitignore'), 'node_modules/\n');
  git(['add', '-A'], seed);
  git(['commit', '-q', '-m', 'Initial commit'], seed);
  git(['init', '-q', '--bare', '-b', 'main', TEST_GIT_REMOTE]);
  git(['push', '-q', TEST_GIT_REMOTE, 'main:main'], seed);
  git(['clone', '-q', TEST_GIT_REMOTE, TEST_CLONE]);
  git(
    [
      'remote',
      'set-url',
      'origin',
      `https://github.com/${testEnv.TARGET_REPO}.git`,
    ],
    TEST_CLONE,
  );
  rmSync(seed, { recursive: true, force: true });
  mkdirSync(TEST_WORKTREES);
}
