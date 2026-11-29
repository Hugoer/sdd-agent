// Spec 8 (plan WP23): the tests' own git, outside the bot's runner, to build and look at the git fixture. Isolated
// like the bot's, so a developer's global settings (`commit.gpgsign`, a hook, a global ignore file) can't break it.
import { execFileSync } from 'node:child_process';
import { TEST_WORKSPACE_ROOT } from './test-env.js';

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
