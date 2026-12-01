import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { TaskRef } from '../src/contracts/issue-provider.js';
import type { Env } from '../src/config/env.schema.js';
import type { WebhookEvent } from '../src/generated/prisma/client.js';
import { SetupCommandRunner } from '../src/workspace/setup-command.js';
import { WorkspaceLeaseService } from '../src/workspace/workspace-lease.service.js';
import { WorkspaceService } from '../src/workspace/workspace.service.js';
import { WorktreesService } from '../src/workspace/worktrees.service.js';
import { startApp, waitFor, type TestApp } from './app.js';
import { resetDatabase } from './db.js';
import { commentNow } from './documents-helpers.js';
import { HUMAN, issuesLabeled } from './fixtures/github/payloads.js';
import { fixtureGit } from './git-fixture.js';
import { deliver, seedIssue, seedWorkflow, store } from './router-helpers.js';
import {
  TEST_CLONE,
  TEST_GIT_REMOTE,
  TEST_WORKSPACE_ROOT,
  TEST_WORKTREES,
} from './test-env.js';

// Spec 8, plan T14: the preparation's stops (WG3, WGW9, WGW10, WGW26), the env file (WG6), and the crash and shutdown
// paths (WP1, WGW3, WGW27, WP18) end to end, on the git fixture with the real `workspace` handler and hooks.

const CODE_STOP = 'stopped at step `code`';

type Settings = Partial<Record<keyof Env, string>>;

/** One app per set of settings (each is read at startup); a test of it starts on an empty database and fixture. */
function suite(env: Settings = {}, base = 'main') {
  const s = {} as {
    t: TestApp;
    readyToCode(number: number): Promise<TaskRef>;
    approved(number: number): Promise<WebhookEvent>;
  };
  beforeAll(async () => {
    s.t = await startApp({ documents: 'real', workspace: 'real', env });
  });
  beforeEach(async () => {
    await resetDatabase(s.t.prisma);
    s.t.issues.calls.length = 0;
    s.t.issues.setAccessLevel(HUMAN, 'approver');
    seedWorkflow(s.t.repo, base);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await s.t.app.close();
  });
  s.readyToCode = async (number) => {
    const issue = seedIssue(s.t, number, { labels: ['workflow: code-only'] });
    await deliver(s.t, issuesLabeled({ number, label: 'workflow: code-only' }));
    return issue;
  };
  s.approved = async (number) => {
    const row = await deliver(
      s.t,
      commentNow(number, number * 100 + 1, '/approve'),
    );
    expect(row).toMatchObject({ status: 'WAITING_WORKSPACE' });
    return row;
  };
  return s;
}

const jobs = (t: TestApp) =>
  t.prisma.workspaceJob.findMany({ orderBy: { createdAt: 'asc' } });
const eventOf = (t: TestApp, id: string) =>
  t.prisma.webhookEvent.findUniqueOrThrow({ where: { id } });
const runOf = (t: TestApp) => t.prisma.run.findFirstOrThrow();
const stopsOf = (t: TestApp, issue: TaskRef) =>
  t.issues
    .commentsOf(issue)
    .map(({ body }) => body)
    .filter((body) => body.includes('⚠️ **Run'));
const folderOf = (name: string) => join(TEST_WORKTREES, name);
const cloneMain = () => fixtureGit(['rev-parse', 'main'], TEST_CLONE);

/** Each folder's HEAD and plain `git status` (no bot ignore file), read just before the job's end removes it. */
function atRemoval(t: TestApp): { head: string; status: string }[] {
  const worktrees = t.app.get(WorktreesService);
  const remove = worktrees.remove.bind(worktrees);
  const seen: { head: string; status: string }[] = [];
  vi.spyOn(worktrees, 'remove').mockImplementation((folder: string) => {
    seen.push({
      head: fixtureGit(['rev-parse', 'HEAD'], folder),
      status: fixtureGit(['status', '--porcelain'], folder),
    });
    return remove(folder);
  });
  return seen;
}

/** WP34: the running setup command's process id, from its record, once it exists. */
function setupPid(folder: string, timeoutMs?: number): Promise<number> {
  const record = join(TEST_WORKTREES, '.sdd-agent', `${folder}.setup`);
  return waitFor(
    () =>
      Promise.resolve(
        existsSync(record)
          ? (JSON.parse(readFileSync(record, 'utf8')) as { pid: number }).pid
          : undefined,
      ),
    timeoutMs,
  );
}

/** Every line the app logs from now on, at any level. */
function logLines(): string[] {
  const lines: string[] = [];
  for (const level of ['log', 'warn', 'error'] as const)
    vi.spyOn(Logger.prototype, level).mockImplementation((message: unknown) => {
      lines.push(String(message));
    });
  return lines;
}

describe('the run’s folder (WG3, WGW10)', () => {
  const s = suite();

  it('a file left in the folder → WS_DIRTY, kept; `/retry` without cleaning → the same stop; cleaned + `/retry` → a fresh fetch, the `code` stop', async () => {
    const { t } = s;
    const issue = await s.readyToCode(101);
    await s.approved(101);
    // What a crashed pass of run 1 left: its worktree, with a change and a new file.
    const folder = folderOf('101-run-1');
    await t.app.get(WorktreesService).create(folder, cloneMain());
    writeFileSync(join(folder, 'README.md'), '# Edited by hand\n');
    writeFileSync(join(folder, 'scratch.txt'), 'notes\n');

    expect(await t.worker.drainCodingOnce()).toBe(1);
    expect(stopsOf(t, issue)).toHaveLength(1);
    const [dirty] = stopsOf(t, issue);
    expect(dirty).toContain(
      "**Run 1 stopped before coding:** the bot's worktree for this run (folder `101-run-1` in " +
        '`WORKSPACE_WORKTREES_PATH`) has uncommitted changes',
    );
    expect(dirty).toContain('* Changed: `README.md`\n* New: `scratch.txt`');
    expect(dirty).not.toContain(TEST_WORKTREES);
    expect(readFileSync(join(folder, 'scratch.txt'), 'utf8')).toBe('notes\n');
    expect(await runOf(t)).toMatchObject({
      stopStep: 'workspace',
      stopCause: 'workspace-dirty',
    });
    expect(await jobs(t)).toMatchObject([
      { outcome: 'dirty', cause: 'workspace-dirty', worktree: 'kept' },
    ]);

    // `/retry` without cleaning: the same stop as a new comment.
    await deliver(t, commentNow(101, 10102, '/retry'));
    expect(await t.worker.drainCodingOnce()).toBe(1);
    expect(stopsOf(t, issue)).toHaveLength(2);
    expect(stopsOf(t, issue)[1]).toContain('* New: `scratch.txt`');

    // Cleaned, while `main` moved on GitHub: `/retry` makes it again from a fresh fetch.
    rmSync(join(folder, 'scratch.txt'));
    fixtureGit(['checkout', '--', 'README.md'], folder);
    const before = fixtureGit(['rev-parse', 'main'], TEST_GIT_REMOTE);
    const moved = fixtureGit(
      ['commit-tree', `${before}^{tree}`, '-p', before, '-m', 'main moved on'],
      TEST_GIT_REMOTE,
    );
    fixtureGit(['update-ref', 'refs/heads/main', moved], TEST_GIT_REMOTE);
    try {
      const seen = atRemoval(t);
      await deliver(t, commentNow(101, 10103, '/retry'));
      expect(await t.worker.drainCodingOnce()).toBe(1);

      // WGW10: the clean folder removed and made again (old HEAD), then removed at the job's end (the fresh fetch).
      expect(seen.map(({ head }) => head)).toEqual([before, moved]);
      expect(stopsOf(t, issue).at(-1)).toContain(CODE_STOP);
      expect(
        (await jobs(t)).map(({ outcome, worktree }) => [outcome, worktree]),
      ).toEqual([
        ['dirty', 'kept'],
        ['dirty', 'kept'],
        ['ready', 'removed'],
      ]);
      expect((await jobs(t))[2].baseCommit).toBe(moved);
      expect(existsSync(folder)).toBe(false);
    } finally {
      fixtureGit(['update-ref', 'refs/heads/main', before], TEST_GIT_REMOTE);
    }
  });

  it('a folder of the run’s name that isn’t a worktree → `workspace-folder` at once, the folder untouched', async () => {
    const { t } = s;
    const issue = await s.readyToCode(102);
    const approve = await s.approved(102);
    const folder = folderOf('102-run-1');
    mkdirSync(folder);
    writeFileSync(join(folder, 'mine.md'), 'mine\n');

    await t.worker.drainCodingOnce();

    expect(await eventOf(t, approve.id)).toMatchObject({
      status: 'FAILED',
      attempts: 1,
    });
    expect(stopsOf(t, issue)).toEqual([
      expect.stringContaining(
        "**Run 1 stopped at step `workspace`:** the folder `102-run-1` in `WORKSPACE_WORKTREES_PATH` isn't one of " +
          "the clone's worktrees, so the bot didn't touch it; move it away. (`workspace-folder`)",
      ),
    ]);
    expect(readFileSync(join(folder, 'mine.md'), 'utf8')).toBe('mine\n');
    expect(await jobs(t)).toMatchObject([
      { outcome: 'failed', cause: 'workspace-folder', worktree: 'none' },
    ]);
  });

  it('an unreachable remote → retried with 5 s and 30 s, then row 28’s `provider-error` stop', async () => {
    const { t } = s;
    const issue = await s.readyToCode(103);
    const approve = await s.approved(103);
    const remote = t.repo.remoteUrl;
    t.repo.remoteUrl = `file://${join(TEST_WORKSPACE_ROOT, 'no-such-remote.git')}`;
    try {
      for (let attempt = 1; attempt <= 3; attempt++) {
        await t.worker.drainCodingOnce();
        if (attempt === 3) break;
        expect(await eventOf(t, approve.id)).toMatchObject({
          status: 'WAITING_WORKSPACE',
          attempts: attempt,
          lastError:
            "the bot's fetch of `main` from GitHub failed (the network or GitHub)",
        });
        expect(stopsOf(t, issue)).toEqual([]);
        await t.prisma.webhookEvent.update({
          where: { id: approve.id },
          data: { availableAt: new Date(Date.now() - 1) },
        });
      }
    } finally {
      t.repo.remoteUrl = remote;
    }

    expect(await eventOf(t, approve.id)).toMatchObject({
      status: 'FAILED',
      attempts: 3,
    });
    expect(await runOf(t)).toMatchObject({
      stopStep: 'workspace',
      stopCause: 'provider-error',
    });
    expect(stopsOf(t, issue)).toHaveLength(1);
    expect(await jobs(t)).toMatchObject([
      { outcome: 'failed', cause: 'provider-error', worktree: 'none' },
    ]);
  });

  it('WGW3: a crash between the coding worker’s claim and its take → the normal worker hands it back, never prepares', async () => {
    const { t } = s;
    await s.readyToCode(104);
    const approve = await s.approved(104);
    const [opened] = await jobs(t);
    // The coding worker claimed it, then the app died before the take: PROCESSING, the workspace lease free.
    await t.prisma.webhookEvent.update({
      where: { id: approve.id },
      data: { status: 'PROCESSING', attempts: 1 },
    });
    const prepare = vi.spyOn(t.app.get(WorkspaceService), 'prepare');

    expect(await t.worker.resetInterrupted()).toBe(1);
    expect(await eventOf(t, approve.id)).toMatchObject({ status: 'PENDING' });
    await t.worker.drainOnce();

    expect(await eventOf(t, approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 0,
    });
    expect(await jobs(t)).toMatchObject([
      { id: opened.id, startedAt: null, endedAt: null },
    ]);
    expect(prepare).not.toHaveBeenCalled();
    expect(existsSync(folderOf('104-run-1'))).toBe(false);
  });

  it('WP1: a crash during the setup command → back in the coding queue, its open row continued, no second row', async () => {
    const { t } = s;
    const issue = await s.readyToCode(105);
    const approve = await s.approved(105);
    const [opened] = await jobs(t);
    // What the crashed pass left: its event PROCESSING, the workspace lease held for it, the row started, the folder.
    await t.prisma.webhookEvent.update({
      where: { id: approve.id },
      data: { status: 'PROCESSING', attempts: 1 },
    });
    await t.prisma.workspaceJob.update({
      where: { id: opened.id },
      data: { startedAt: new Date() },
    });
    expect(
      await t.app
        .get(WorkspaceLeaseService)
        .claim({ eventId: approve.id, taskId: opened.taskId }),
    ).toBe(true);
    await t.app
      .get(WorktreesService)
      .create(folderOf('105-run-1'), cloneMain());

    expect(await t.worker.resetInterrupted()).toBe(1);
    expect(await eventOf(t, approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 1,
    });
    expect(await t.worker.drainCodingOnce()).toBe(1);

    expect(await jobs(t)).toMatchObject([
      { id: opened.id, outcome: 'ready', worktree: 'removed' },
    ]);
    expect(stopsOf(t, issue)).toEqual([expect.stringContaining(CODE_STOP)]);
    expect(await eventOf(t, approve.id)).toMatchObject({
      status: 'FAILED',
      attempts: 2,
    });
  });
});

describe('an unknown base branch (WGW26)', () => {
  const s = suite({ TARGET_BASE_BRANCH: 'develop' }, 'develop');

  it('`workflow.json` on `develop` but no such branch on the remote → `workspace-fetch` at once', async () => {
    const { t } = s;
    const issue = await s.readyToCode(106);
    const approve = await s.approved(106);

    await t.worker.drainCodingOnce();

    expect(await eventOf(t, approve.id)).toMatchObject({
      status: 'FAILED',
      attempts: 1,
    });
    expect(stopsOf(t, issue)).toEqual([
      expect.stringContaining(
        "**Run 1 stopped at step `workspace`:** GitHub refused the bot's fetch of `develop`: the branch doesn't " +
          "exist or the App can't read the repo. (`workspace-fetch`)",
      ),
    ]);
    expect(await jobs(t)).toMatchObject([
      {
        outcome: 'failed',
        cause: 'workspace-fetch',
        worktree: 'none',
        baseCommit: null,
      },
    ]);
  });
});

describe('the setup command fails (WGW9)', () => {
  const s = suite({ WORKSPACE_SETUP_COMMAND: 'false' });

  it('`false` → `workspace-setup` with "(no output)", the clean folder removed, the row with the command and its exit code', async () => {
    const { t } = s;
    const issue = await s.readyToCode(107);
    await s.approved(107);

    await t.worker.drainCodingOnce();

    expect(stopsOf(t, issue)).toEqual([
      expect.stringContaining(
        "**Run 1 stopped before coding:** the setup command `false` failed (exit code 1) in the bot's worktree " +
          '`107-run-1`. Its last lines: (no output)',
      ),
    ]);
    expect(stopsOf(t, issue)[0]).toMatch(
      /`\/retry` to continue run 1\.\n\n- To start again from scratch: remove the `workflow: code-only` label and add it again\.$/,
    );
    expect(await runOf(t)).toMatchObject({
      stopStep: 'workspace',
      stopCause: 'workspace-setup',
    });
    expect(existsSync(folderOf('107-run-1'))).toBe(false);
    expect(await jobs(t)).toMatchObject([
      {
        outcome: 'failed',
        cause: 'workspace-setup',
        worktree: 'removed',
        setupCommand: 'false',
        setupExitCode: 1,
        setupOutput: '',
      },
    ]);
  });
});

describe('the setup command changes a tracked file (WGW9)', () => {
  const s = suite({ WORKSPACE_SETUP_COMMAND: 'cp .gitignore README.md' });

  it('→ `workspace-setup-changed` naming the file, the folder kept, "kept (setup changed files)" in the log', async () => {
    const { t } = s;
    const issue = await s.readyToCode(108);
    await s.approved(108);
    const logs = logLines();

    await t.worker.drainCodingOnce();

    expect(stopsOf(t, issue)).toEqual([
      expect.stringContaining(
        "the setup command `cp .gitignore README.md` changed files in the bot's worktree `108-run-1`: `README.md`. " +
          "The Coder would commit them, so the bot didn't start.",
      ),
    ]);
    expect(existsSync(folderOf('108-run-1'))).toBe(true);
    expect(await jobs(t)).toMatchObject([
      {
        outcome: 'failed',
        cause: 'workspace-setup-changed',
        worktree: 'kept',
        setupExitCode: 0,
      },
    ]);
    expect(logs).toContain(
      '#108 run 1: worktree 108-run-1 kept (setup changed files)',
    );
  });
});

describe('the env file (WG6) and the setup command’s output', () => {
  const envFile = join(TEST_WORKSPACE_ROOT, 'stops-suite.env');
  // Built at runtime, so no file of the repo holds it.
  const value = ['s3cr3t', 'value', '4711'].join('-');
  writeFileSync(envFile, `API_TOKEN=${value}\n`);
  const s = suite({
    WORKSPACE_ENV_FILE: envFile,
    WORKSPACE_SETUP_COMMAND: 'cat .env missing-file',
  });
  afterAll(() => rmSync(envFile, { force: true }));

  it('copied (`?? .env` in a plain status, still clean for the bot); its value blanked in the comment, the row and the log; in no table', async () => {
    const { t } = s;
    const issue = await s.readyToCode(109);
    await s.approved(109);
    const seen = atRemoval(t);
    const logs = logLines();

    await t.worker.drainCodingOnce();

    const [stop] = stopsOf(t, issue);
    expect(stop).toContain(
      'the setup command `cat .env missing-file` failed (exit code 1)',
    );
    expect(stop).toContain('API_TOKEN=[REDACTED: env API_TOKEN]');
    expect(stop).toContain('cat: missing-file: No such file or directory');
    expect(stop).not.toContain(value);
    expect(seen).toHaveLength(1);
    expect(seen[0].status).toContain('?? .env');
    const [row] = await jobs(t);
    expect(row).toMatchObject({ envFile: true, worktree: 'removed' });
    expect(row.setupOutput).toContain('API_TOKEN=[REDACTED: env API_TOKEN]');
    expect(logs.join('\n')).toContain('API_TOKEN=[REDACTED: env API_TOKEN]');
    expect(logs.join('\n')).not.toContain(value);

    const tables = await t.prisma.$queryRaw<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    const holding: string[] = [];
    for (const { table_name } of tables) {
      const [{ n }] = await t.prisma.$queryRawUnsafe<{ n: bigint }[]>(
        `SELECT count(*) AS n FROM "${table_name}" t WHERE row_to_json(t)::text LIKE $1`,
        `%${value}%`,
      );
      if (n > 0n) holding.push(table_name);
    }
    expect(holding).toEqual([]);
  });
});

describe('a signal the bot didn’t send (WP18)', () => {
  const s = suite({ WORKSPACE_SETUP_COMMAND: 'sleep 3' });

  it('the setup command ended by `SIGTERM` from outside (a `watch` reload) → no stop, back in the queue, run again', async () => {
    const { t } = s;
    const issue = await s.readyToCode(110);
    const approve = await s.approved(110);
    const setup = t.app.get(SetupCommandRunner);
    const run = vi.spyOn(setup, 'run');

    const coding = t.worker.drainCodingOnce();
    const pid = await setupPid('110-run-1');
    process.kill(pid, 'SIGTERM');

    expect(await coding).toBe(2);
    expect(run).toHaveBeenCalledTimes(2);
    expect(stopsOf(t, issue)).toEqual([expect.stringContaining(CODE_STOP)]);
    expect(await jobs(t)).toMatchObject([
      { outcome: 'ready', worktree: 'removed' },
    ]);
    expect(await eventOf(t, approve.id)).toMatchObject({
      status: 'FAILED',
      attempts: 1,
    });
  }, 20_000);
});

describe('a shutdown during the setup command (WGW27)', () => {
  it('`sleep 30` → the command gone within a second, the approval back in the coding queue', async () => {
    const t = await startApp({
      pollingWorker: true,
      documents: 'real',
      workspace: 'real',
      env: { WORKSPACE_SETUP_COMMAND: 'sleep 30' },
    });
    let closed = false;
    try {
      t.issues.setAccessLevel(HUMAN, 'approver');
      seedWorkflow(t.repo);
      seedIssue(t, 111, { labels: ['workflow: code-only'] });
      await store(
        t,
        issuesLabeled({ number: 111, label: 'workflow: code-only' }),
      );
      await waitFor(() =>
        t.prisma.task.findFirst({ where: { status: 'ready-for-dev' } }),
      );
      const approve = await store(t, commentNow(111, 11101, '/approve'));
      const pid = await setupPid('111-run-1', 10_000);

      const started = Date.now();
      closed = true;
      await t.app.close();

      expect(Date.now() - started).toBeLessThan(1_000);
      expect(() => process.kill(pid, 0)).toThrow();
      const check = await startApp({ keepData: true });
      try {
        expect(
          await check.prisma.webhookEvent.findUniqueOrThrow({
            where: { id: approve.id },
          }),
        ).toMatchObject({ status: 'WAITING_WORKSPACE', attempts: 0 });
      } finally {
        await check.app.close();
      }
    } finally {
      if (!closed) await t.app.close();
    }
  }, 30_000);
});
