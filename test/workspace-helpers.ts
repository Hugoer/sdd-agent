// Spec 8: the workspace's services built by hand on the git fixture, for suites that test them without an app.
import { ConfigService } from '@nestjs/config';
import type { Env } from '../src/config/env.schema.js';
import { SecretScanner } from '../src/secret-scan/secret-scanner.js';
import { GitRunner } from '../src/workspace/git-runner.js';
import { SetupCommandRunner } from '../src/workspace/setup-command.js';
import {
  WorkspaceService,
  type WorkspaceGitOptions,
} from '../src/workspace/workspace.service.js';
import { WorktreesService } from '../src/workspace/worktrees.service.js';
import { InMemoryRepoProvider } from './fakes/in-memory-repo-provider.js';
import {
  TEST_CLONE,
  TEST_GIT_REMOTE,
  TEST_WORKTREES,
  testEnv,
} from './test-env.js';

/** The services on the fixture: the clone, the worktrees folder, and a fake whose remote is the bare one. */
export function buildWorkspace(
  env: Partial<Record<keyof Env, string>> = {},
  options: WorkspaceGitOptions = {},
) {
  const config = new ConfigService<Env, true>({
    GITHUB_WEBHOOK_SECRET: testEnv.GITHUB_WEBHOOK_SECRET,
    GOOGLE_API_KEY: testEnv.GOOGLE_API_KEY,
    TARGET_BASE_BRANCH: 'main',
    WORKSPACE_REPO_PATH: TEST_CLONE,
    WORKSPACE_WORKTREES_PATH: TEST_WORKTREES,
    WORKSPACE_SETUP_COMMAND: '',
    WORKSPACE_ENV_FILE: '',
    WORKSPACE_ENV_FILE_NAME: '.env',
    ...env,
  });
  const git = new GitRunner(config);
  const worktrees = new WorktreesService(git, config);
  const repo = new InMemoryRepoProvider(testEnv.TARGET_REPO);
  repo.remoteUrl = `file://${TEST_GIT_REMOTE}`;
  const service = new WorkspaceService(
    config,
    git,
    worktrees,
    new SetupCommandRunner(),
    repo,
    new SecretScanner(config),
    options,
  );
  return { service, worktrees, repo, git };
}
