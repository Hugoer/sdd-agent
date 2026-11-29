import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { validateEnv } from '../src/config/env.schema.js';
import { PrismaModule } from '../src/prisma/prisma.module.js';
import { InterruptedError } from '../src/contracts/interrupted-error.js';
import { WorkspaceError } from '../src/contracts/workspace-error.js';
import { writeIgnoreFile } from '../src/workspace/env-file.js';
import { BOT_IGNORE_FILE } from '../src/workspace/git-runner.js';
import { WorkspaceGitModule } from '../src/workspace/workspace-git.module.js';
import {
  WorkspaceService,
  type PrepareResult,
} from '../src/workspace/workspace.service.js';
import { offlineProviders } from './app.js';
import { InMemoryRepoProvider } from './fakes/in-memory-repo-provider.js';
import { fixtureGit, resetGitFixture } from './git-fixture.js';
import {
  TEST_CLONE,
  TEST_GIT_REMOTE,
  TEST_WORKTREES,
  testEnv,
} from './test-env.js';
import { buildWorkspace } from './workspace-helpers.js';

// Spec 8, plan T5: `WorkspaceService.prepare` on the git fixture, with the services built by hand (one test builds
// them through WorkspaceGitModule). The bare remote plays GitHub; nothing reaches the network.
const worktreesReal = realpathSync(TEST_WORKTREES);
const name = '42-run-2';
const folder = join(worktreesReal, name);
const job = { issue: 42, run: 2 };
const record = join(TEST_WORKTREES, '.sdd-agent', `${name}.setup`);
const remoteMain = () => fixtureGit(['rev-parse', 'main'], TEST_GIT_REMOTE);
const envDir = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-agent-env-')));
const envFile = join(envDir, 'sandbox.env');

const workspace = buildWorkspace;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A `sleep 30` in its own group with a record, as an earlier app's setup command left by a `kill -9` (WP34). */
function leftover(started?: string): number {
  const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
  child.unref();
  const pid = child.pid!;
  const lstart = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
    encoding: 'utf8',
  }).trim();
  mkdirSync(join(TEST_WORKTREES, '.sdd-agent'), { recursive: true });
  writeFileSync(record, JSON.stringify({ pid, started: started ?? lstart }));
  return pid;
}

const ignoreFile = join(TEST_WORKTREES, BOT_IGNORE_FILE);

beforeAll(async () => {
  writeFileSync(envFile, 'SANDBOX_TEST_SECRET=spec8-check-0001\n');
  await writeIgnoreFile(ignoreFile, '.env');
});
beforeEach(() => resetGitFixture());
afterAll(() => {
  resetGitFixture();
  rmSync(envDir, { recursive: true, force: true });
});

describe("the run's worktree (WG4, WGW10)", () => {
  it('is made at the fetched commit, detached, with a fresh token, and listed until it is removed', async () => {
    const { service, worktrees, repo } = workspace();

    const result = await service.prepare(job);

    expect(result).toMatchObject({
      outcome: 'ready',
      folder,
      name,
      baseBranch: 'main',
      baseCommit: remoteMain(),
      envFile: false,
      setup: null,
      timings: { setupMs: null },
    });
    expect(fixtureGit(['rev-parse', 'HEAD'], folder)).toBe(remoteMain());
    expect(fixtureGit(['branch', '--show-current'], folder)).toBe('');
    expect(
      repo.calls.filter(({ method }) => method === 'getPushCredentials'),
    ).toHaveLength(1);
    expect(await worktrees.kept()).toEqual([name]);
    expect(await worktrees.remove(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
    expect(await worktrees.kept()).toEqual([]);
  });

  it("copies the env file, which the bot's status never sees, and it goes with the folder (WG6)", async () => {
    const { service, worktrees } = workspace({ WORKSPACE_ENV_FILE: envFile });

    expect(await service.prepare(job)).toMatchObject({
      outcome: 'ready',
      envFile: true,
    });
    expect(readFileSync(join(folder, '.env'), 'utf8')).toBe(
      'SANDBOX_TEST_SECRET=spec8-check-0001\n',
    );
    expect(fixtureGit(['status', '--porcelain'], folder)).toBe('?? .env');
    expect(await worktrees.changes(folder)).toEqual({ changed: [], added: [] });
    expect(await worktrees.remove(folder)).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  it('a nested env file name is ignored too (WP20, WP29)', async () => {
    await writeIgnoreFile(ignoreFile, 'apps/web/.env.local');
    try {
      const { service, worktrees } = workspace({
        WORKSPACE_ENV_FILE: envFile,
        WORKSPACE_ENV_FILE_NAME: 'apps/web/.env.local',
      });
      await service.prepare(job);
      expect(existsSync(join(folder, 'apps/web/.env.local'))).toBe(true);
      expect(await worktrees.changes(folder)).toEqual({
        changed: [],
        added: [],
      });
    } finally {
      await writeIgnoreFile(ignoreFile, '.env');
    }
  });

  it('is kept with a new or a changed file; the next pass finds it dirty and touches nothing (WG3)', async () => {
    const { service, worktrees } = workspace();
    await service.prepare(job);
    writeFileSync(join(folder, 'scratch.txt'), 'left by a crash\n');
    writeFileSync(join(folder, 'README.md'), 'changed by hand\n');

    expect(await worktrees.remove(folder)).toBe(false);
    expect(existsSync(folder)).toBe(true);
    expect(await service.prepare(job)).toEqual({
      outcome: 'dirty',
      folder,
      name,
      changes: { changed: ['README.md'], added: ['scratch.txt'] },
    });
    expect(readFileSync(join(folder, 'scratch.txt'), 'utf8')).toBe(
      'left by a crash\n',
    );
  });

  it("a clean folder an earlier pass left is made again from today's base branch (WGW10)", async () => {
    fixtureGit(['update-ref', 'refs/heads/t5-base', 'main'], TEST_GIT_REMOTE);
    const { service } = workspace({ TARGET_BASE_BRANCH: 't5-base' });
    const first = await service.prepare(job);
    const tree = fixtureGit(['rev-parse', 'main^{tree}'], TEST_GIT_REMOTE);
    const moved = fixtureGit(
      ['commit-tree', tree, '-p', 't5-base', '-m', 'Moved on'],
      TEST_GIT_REMOTE,
    );
    fixtureGit(['update-ref', 'refs/heads/t5-base', moved], TEST_GIT_REMOTE);

    const second = await service.prepare(job);

    expect(first).toMatchObject({ outcome: 'ready', baseCommit: remoteMain() });
    expect(second).toMatchObject({ outcome: 'ready', baseCommit: moved });
    expect(fixtureGit(['rev-parse', 'HEAD'], folder)).toBe(moved);
  });

  it("a folder of the run's name that isn't one of the clone's worktrees → workspace-folder, untouched", async () => {
    mkdirSync(folder);
    writeFileSync(join(folder, 'mine.txt'), "a person's\n");
    const { service } = workspace();

    const error = await service.prepare(job).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WorkspaceError);
    expect(error).toMatchObject({
      code: 'workspace-folder',
      message:
        "the folder `42-run-2` in `WORKSPACE_WORKTREES_PATH` isn't one of the clone's worktrees, so the bot didn't touch it; move it away",
    });
    expect(readFileSync(join(folder, 'mine.txt'), 'utf8')).toBe("a person's\n");
  });

  it("after an rm -rf of the run's folder, clears its entry only and makes it again (WP36)", async () => {
    const elsewhere = realpathSync(
      mkdtempSync(join(tmpdir(), 'sdd-agent-yours-')),
    );
    const yours = join(elsewhere, 'yours');
    fixtureGit(
      ['worktree', 'add', '-q', '--detach', yours, 'main'],
      TEST_CLONE,
    );
    try {
      const { service } = workspace();
      await service.prepare(job);
      rmSync(folder, { recursive: true, force: true });
      rmSync(yours, { recursive: true, force: true });

      expect(await service.prepare(job)).toMatchObject({ outcome: 'ready' });
      expect(existsSync(folder)).toBe(true);
      const list = fixtureGit(['worktree', 'list', '--porcelain'], TEST_CLONE);
      expect(list).toContain(`worktree ${yours}\n`);
      expect(list).toMatch(/prunable/);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});

describe("the developer's clone (WG4, matrix I4)", () => {
  it('with uncommitted changes on a branch: status, branch, origin/*, FETCH_HEAD, .git/config and hooks the same', async () => {
    fixtureGit(['checkout', '-q', '-b', 'wip'], TEST_CLONE);
    writeFileSync(join(TEST_CLONE, 'README.md'), '# Test repo, my edit\n');
    writeFileSync(join(TEST_CLONE, 'notes.txt'), 'mine\n');
    const gitDir = join(TEST_CLONE, '.git');
    const snapshot = () => ({
      status: fixtureGit(['status', '--porcelain'], TEST_CLONE),
      branch: fixtureGit(['branch', '--show-current'], TEST_CLONE),
      origin: fixtureGit(['for-each-ref', 'refs/remotes/'], TEST_CLONE),
      fetchHead: existsSync(join(gitDir, 'FETCH_HEAD')),
      config: readFileSync(join(gitDir, 'config')),
      hooks: readdirSync(join(gitDir, 'hooks'))
        .sort()
        .map((hook) => [hook, readFileSync(join(gitDir, 'hooks', hook))]),
      readme: readFileSync(join(TEST_CLONE, 'README.md'), 'utf8'),
    });
    const before = snapshot();
    try {
      const { service } = workspace({ WORKSPACE_SETUP_COMMAND: 'true' });
      expect(await service.prepare(job)).toMatchObject({ outcome: 'ready' });
      expect(snapshot()).toEqual(before);
    } finally {
      fixtureGit(['checkout', '-q', '-f', 'main'], TEST_CLONE);
      rmSync(join(TEST_CLONE, 'notes.txt'), { force: true });
      fixtureGit(['branch', '-q', '-D', 'wip'], TEST_CLONE);
    }
  });
});

describe('the setup command in prepare (WGW9, WP18, WP34)', () => {
  const failed = (result: PrepareResult) => {
    if (result.outcome !== 'setup-failed')
      throw new Error(`expected setup-failed, got ${result.outcome}`);
    return result;
  };

  it('exit code 0 → ready, with its time', async () => {
    const result = await workspace({
      WORKSPACE_SETUP_COMMAND: 'true',
    }).service.prepare(job);
    expect(result).toMatchObject({
      outcome: 'ready',
      setup: { command: 'true', exitCode: 0, timedOut: false },
    });
    expect(
      result.outcome === 'ready' && result.timings.setupMs,
    ).toBeGreaterThanOrEqual(0);
  });

  it('`false` → setup-failed, exit code 1, no output; the folder stays for the job’s end', async () => {
    const result = failed(
      await workspace({ WORKSPACE_SETUP_COMMAND: 'false' }).service.prepare(
        job,
      ),
    );
    expect(result.setup).toMatchObject({
      exitCode: 1,
      timedOut: false,
      tail: '',
    });
    expect(existsSync(folder)).toBe(true);
  });

  it('out of time → setup-failed with no exit code', async () => {
    const result = failed(
      await workspace(
        { WORKSPACE_SETUP_COMMAND: 'sleep 30' },
        { setupTimeLimitMs: 300 },
      ).service.prepare(job),
    );
    expect(result.setup).toMatchObject({ exitCode: null, timedOut: true });
  });

  it('a command that changes a tracked file → setup-changed, naming it', async () => {
    expect(
      await workspace({
        WORKSPACE_SETUP_COMMAND: 'cp .gitignore README.md',
      }).service.prepare(job),
    ).toMatchObject({
      outcome: 'setup-changed',
      changes: { changed: ['README.md'], added: [] },
    });
  });

  it("blanks the env file's values in its last lines (matrix E1)", async () => {
    const result = failed(
      await workspace({
        WORKSPACE_ENV_FILE: envFile,
        WORKSPACE_SETUP_COMMAND: 'cat .env missing-file',
      }).service.prepare(job),
    );
    expect(result.setup.tail).toContain(
      'SANDBOX_TEST_SECRET=[REDACTED: env SANDBOX_TEST_SECRET]',
    );
    expect(result.setup.tail).toContain('missing-file');
    expect(result.setup.tail).not.toContain('spec8-check-0001');
  });

  it('SIGTERM from outside (a watch reload) → InterruptedError, never setup-failed', async () => {
    const pass = workspace({
      WORKSPACE_SETUP_COMMAND: 'sleep 30',
    }).service.prepare(job);
    for (let i = 0; i < 250 && !existsSync(record); i++)
      await new Promise((resolve) => setTimeout(resolve, 20));
    const { pid } = JSON.parse(readFileSync(record, 'utf8')) as { pid: number };
    process.kill(pid, 'SIGTERM');
    await expect(pass).rejects.toBeInstanceOf(InterruptedError);
  });

  it('a recorded command an earlier app left running is stopped before the folder is touched (WP34)', async () => {
    const pid = leftover();
    mkdirSync(folder); // not a worktree: prepare stops right after the folder check
    const error = await workspace()
      .service.prepare(job)
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'workspace-folder' });
    expect(alive(pid)).toBe(false);
    expect(existsSync(record)).toBe(false);
  });

  it('a record whose process id now has another start time kills nothing (WP34)', async () => {
    const pid = leftover('Thu Jan  1 00:00:00 1970');
    try {
      expect(await workspace().service.prepare(job)).toMatchObject({
        outcome: 'ready',
      });
      expect(alive(pid)).toBe(true);
    } finally {
      process.kill(-pid, 'SIGKILL');
    }
  });
});

describe('WorkspaceGitModule (WP21)', () => {
  it('wires the service to the scanned REPO_PROVIDER and the configuration', async () => {
    const repo = new InMemoryRepoProvider(testEnv.TARGET_REPO);
    repo.remoteUrl = `file://${TEST_GIT_REMOTE}`;
    const moduleRef = await offlineProviders(
      Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
          PrismaModule,
          WorkspaceGitModule,
        ],
      }),
      undefined,
      repo,
    ).compile();
    try {
      expect(await moduleRef.get(WorkspaceService).prepare(job)).toMatchObject({
        outcome: 'ready',
        baseCommit: remoteMain(),
      });
    } finally {
      await moduleRef.close();
    }
  });
});
