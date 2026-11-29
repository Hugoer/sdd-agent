import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { Env } from '../src/config/env.schema.js';
import { GitRunner } from '../src/workspace/git-runner.js';
import {
  WorkspaceStartup,
  WorkspaceStartupError,
} from '../src/workspace/workspace-startup.js';
import { WorktreesService } from '../src/workspace/worktrees.service.js';
import { fixtureGit, resetGitFixture } from './git-fixture.js';
import {
  TEST_CLONE,
  TEST_GIT_REMOTE,
  TEST_WORKTREES,
  testEnv,
} from './test-env.js';

// Spec 8, plan T7: WGW15's checks, one throwaway folder per refused case; the fixture passes them.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-agent-startup-')));
let seq = 0;
const fresh = (name: string) => {
  const path = join(root, `${++seq}-${name}`);
  mkdirSync(path);
  return path;
};

function startup(env: Partial<Record<keyof Env, string>> = {}) {
  const config = new ConfigService<Env, true>({
    TARGET_REPO: testEnv.TARGET_REPO,
    WORKSPACE_REPO_PATH: TEST_CLONE,
    WORKSPACE_WORKTREES_PATH: TEST_WORKTREES,
    WORKSPACE_ENV_FILE: '',
    WORKSPACE_ENV_FILE_NAME: '.env',
    ...env,
  });
  const git = new GitRunner(config);
  return new WorkspaceStartup(config, git, new WorktreesService(git, config));
}

/** A clone of the fixture remote, its `origin` naming TARGET_REPO on GitHub, as the developer's would. */
function clone(): string {
  const path = join(fresh('clone'), 'repo');
  fixtureGit(['clone', '-q', TEST_GIT_REMOTE, path]);
  fixtureGit(
    [
      'remote',
      'set-url',
      'origin',
      `git@github.com:${testEnv.TARGET_REPO}.git`,
    ],
    path,
  );
  return path;
}

async function refusal(
  env: Partial<Record<keyof Env, string>>,
): Promise<string> {
  const error = await startup(env)
    .onModuleInit()
    .catch((e: unknown) => e);
  expect(error).toBeInstanceOf(WorkspaceStartupError);
  return (error as Error).message;
}

let logged: string[] = [];
beforeEach(() => {
  resetGitFixture();
  logged = [];
  vi.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => {
    logged.push(String(message));
  });
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => {
  resetGitFixture();
  rmSync(root, { recursive: true, force: true });
});

describe('WGW15: the startup checks refuse, naming the setting', () => {
  it('a folder that is not a git working tree', async () => {
    expect(await refusal({ WORKSPACE_REPO_PATH: fresh('plain') })).toMatch(
      /^WORKSPACE_REPO_PATH \(.*\) isn't a git working tree: it has no \.git folder$/,
    );
  });

  it('a bare repository', async () => {
    const bare = fresh('bare');
    fixtureGit(['init', '-q', '--bare', join(bare, '.git')]);
    expect(await refusal({ WORKSPACE_REPO_PATH: bare })).toMatch(
      /^WORKSPACE_REPO_PATH \(.*\) is a bare repository/,
    );
  });

  it('a clone with no remote that is TARGET_REPO (this bot repo, say)', async () => {
    const other = clone();
    fixtureGit(
      [
        'remote',
        'set-url',
        'origin',
        'https://github.com/Hugoer/sdd-agent.git',
      ],
      other,
    );
    expect(await refusal({ WORKSPACE_REPO_PATH: other })).toBe(
      `WORKSPACE_REPO_PATH (${other}): none of its remotes is TARGET_REPO (${testEnv.TARGET_REPO}); is it the clone of the right repo?`,
    );
  });

  it.each([
    [
      'url.git@github.com:.insteadOf',
      'https://github.com/',
      'url.git@github.com:.insteadof',
    ],
    [
      'url.https://elsewhere.example/.pushInsteadOf',
      'https://github.com/',
      'url.https://elsewhere.example/.pushinsteadof',
    ],
    [
      'http.https://github.com/.extraheader',
      'AUTHORIZATION: basic dGVzdDp0b2tlbg==',
      'http.https://github.com/.extraheader',
    ],
    ['http.sslVerify', 'false', 'http.sslverify'],
  ])('a rerouting setting in the clone: %s', async (key, value, named) => {
    const rerouted = clone();
    fixtureGit(['config', key, value], rerouted);
    const message = await refusal({ WORKSPACE_REPO_PATH: rerouted });
    expect(message).toContain(`has the git setting \`${named}\``);
    expect(message).not.toContain('dGVzdDp0b2tlbg==');
  });

  it('a rerouting setting reached through an include', async () => {
    const included = clone();
    const extra = join(root, 'extra.gitconfig');
    writeFileSync(
      extra,
      '[url "git@github.com:"]\n\tinsteadOf = https://github.com/\n',
    );
    fixtureGit(['config', 'include.path', extra], included);
    expect(await refusal({ WORKSPACE_REPO_PATH: included })).toContain(
      'url.git@github.com:.insteadof',
    );
  });

  it('the worktrees folder inside the clone, and nothing is created there', async () => {
    const message = await refusal({
      WORKSPACE_WORKTREES_PATH: join(TEST_CLONE, 'worktrees'),
    });
    expect(message).toMatch(
      /^WORKSPACE_WORKTREES_PATH \(.*\) is inside the clone/,
    );
    expect(existsSync(join(TEST_CLONE, 'worktrees'))).toBe(false);
  });

  it('the worktrees folder inside another working tree (this bot repo, say)', async () => {
    const repo = clone();
    const message = await refusal({
      WORKSPACE_WORKTREES_PATH: join(repo, 'nested', 'worktrees'),
    });
    expect(message).toBe(
      `WORKSPACE_WORKTREES_PATH (${join(repo, 'nested', 'worktrees')}) is inside the git working tree ${repo}: put it outside every repo`,
    );
    expect(existsSync(join(repo, 'nested'))).toBe(false);
  });

  it('a missing env file', async () => {
    const missing = join(root, 'missing.env');
    expect(await refusal({ WORKSPACE_ENV_FILE: missing })).toBe(
      `WORKSPACE_ENV_FILE (${missing}) isn't a readable file`,
    );
  });

  it('an env file inside the worktrees folder', async () => {
    const inside = join(TEST_WORKTREES, 'sandbox.env');
    writeFileSync(inside, 'A=1\n');
    expect(await refusal({ WORKSPACE_ENV_FILE: inside })).toMatch(
      /^WORKSPACE_ENV_FILE \(.*\) is inside the clone or the worktrees folder/,
    );
  });
});

describe('WGW15: the fixture passes', () => {
  it('writes the bot’s ignore file, creates a missing worktrees folder, and says "kept: none"', async () => {
    const worktrees = join(fresh('parent'), 'worktrees');
    await startup({ WORKSPACE_WORKTREES_PATH: worktrees }).onModuleInit();
    expect(existsSync(worktrees)).toBe(true);
    expect(readFileSync(join(worktrees, '.sdd-agent-ignore'), 'utf8')).toBe(
      '/.env\n',
    );
    expect(logged).toContain(
      `workspace: git ${fixtureGit(['--version']).replace('git version ', '').split(' ')[0]} · clone ${TEST_CLONE} (${testEnv.TARGET_REPO}) · worktrees ${worktrees} · kept: none`,
    );
  });

  it('lists a kept worktree by name', async () => {
    const folder = join(realpathSync(TEST_WORKTREES), '7-run-1');
    fixtureGit(
      ['worktree', 'add', '-q', '--detach', folder, 'main'],
      TEST_CLONE,
    );
    await startup().onModuleInit();
    expect(logged.at(-1)).toMatch(/ · kept: 7-run-1$/);
  });

  it('accepts an env file outside both folders, nested name and all', async () => {
    const envFile = join(fresh('config'), 'sandbox.env');
    writeFileSync(envFile, 'SANDBOX_TEST_SECRET=spec8-check-0001\n');
    await startup({
      WORKSPACE_ENV_FILE: envFile,
      WORKSPACE_ENV_FILE_NAME: 'apps/web/.env.local',
    }).onModuleInit();
    expect(
      readFileSync(join(TEST_WORKTREES, '.sdd-agent-ignore'), 'utf8'),
    ).toBe('/apps/web/.env.local\n');
    await startup().onModuleInit(); // back to the suites' own name
  });
});
