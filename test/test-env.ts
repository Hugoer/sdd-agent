// Environment for integration tests. Test values win over a developer's .env:
// ConfigModule and prisma.config.ts never override variables already set.
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const TEST_DATABASE_NAME = 'sdd_agent_test';

/** Spec 8 (plan WP23): the git fixture `global-setup` builds fresh per run. No network: the bare remote plays GitHub. */
export const TEST_WORKSPACE_ROOT = join(tmpdir(), 'sdd-agent-test-workspace');
/** The remote: a bare repo with one commit on `main`. */
export const TEST_GIT_REMOTE = join(TEST_WORKSPACE_ROOT, 'remote.git');
/** The developer's clone (`WORKSPACE_REPO_PATH`): its `origin` names TARGET_REPO on GitHub and is never fetched. */
export const TEST_CLONE = join(TEST_WORKSPACE_ROOT, 'clone');
/** `WORKSPACE_WORKTREES_PATH`. */
export const TEST_WORKTREES = join(TEST_WORKSPACE_ROOT, 'worktrees');

export const testEnv = {
  DATABASE_URL: `postgresql://sdd_agent:sdd_agent@localhost:5434/${TEST_DATABASE_NAME}`,
  GITHUB_WEBHOOK_SECRET: 'test-webhook-secret',
  GITHUB_APP_ID: '1',
  GITHUB_APP_PRIVATE_KEY_PATH: 'test/fixtures/fake-app-key.txt',
  TARGET_REPO: 'test-owner/test-repo',
  NGROK_DOMAIN: '',
  // Made up and not key-shaped: no test may reach Google.
  GOOGLE_API_KEY: 'test-google-api-key',
  TARGET_BASE_BRANCH: 'main',
  // Spec 6: the defaults, so a developer's .env can't change what the suites expect.
  GRILL_MAX_ROUNDS: '5',
  GRILL_MAX_QUESTIONS_PER_ROUND: '3',
  GRILL_CONFIDENCE_THRESHOLD: '95',
  // Spec 11: the defaults (a limit suite sets its own before boot).
  SKILL_DISCOVERY_MAX_LOADS: '10',
  SKILL_DISCOVERY_MAX_BYTES: '204800',
  // Spec 14: the default.
  APPROVAL_LARGE_CHANGE_FILES: '15',
  // Spec 8: the git fixture, and the defaults (a suite sets its own setup command or env file before boot).
  WORKSPACE_REPO_PATH: TEST_CLONE,
  WORKSPACE_WORKTREES_PATH: TEST_WORKTREES,
  WORKSPACE_SETUP_COMMAND: '',
  WORKSPACE_LEASE_SECONDS: '300',
  WORKSPACE_ENV_FILE: '',
  WORKSPACE_ENV_FILE_NAME: '.env',
};
