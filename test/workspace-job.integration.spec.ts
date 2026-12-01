import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { ProviderError } from '../src/contracts/provider-error.js';
import { SetupCommandRunner } from '../src/workspace/setup-command.js';
import { WorkspaceJobsStore } from '../src/workspace/workspace-jobs.store.js';
import { WorktreesService } from '../src/workspace/worktrees.service.js';
import { startApp, type TestApp } from './app.js';
import { resetDatabase } from './db.js';
import { commentNow } from './documents-helpers.js';
import { HUMAN, issuesLabeled } from './fixtures/github/payloads.js';
import { fixtureGit } from './git-fixture.js';
import {
  askedRound1,
  botComments,
  commented,
  grillAnswer,
} from './grill-helpers.js';
import { deliver, seedIssue, seedWorkflow } from './router-helpers.js';
import { TEST_CLONE, TEST_GIT_REMOTE, TEST_WORKTREES } from './test-env.js';

// Spec 8, plan T13: one coding job end to end on the git fixture (WG1, WG4, WG8, WGW1, WGW3, WGW11, WGW17, WGW19,
// matrix "A coding job, until spec 9"): the real `workspace` handler and hooks, the manual worker's two drains.

const CODE_STOP = 'stopped at step `code`';

/** The developer's clone as T5 compares it (WG4, matrix I4): what the bot must never change. */
function cloneSnapshot() {
  const gitDir = join(TEST_CLONE, '.git');
  return {
    status: fixtureGit(['status', '--porcelain'], TEST_CLONE),
    branch: fixtureGit(['branch', '--show-current'], TEST_CLONE),
    heads: fixtureGit(['for-each-ref', 'refs/heads/'], TEST_CLONE),
    origin: fixtureGit(['for-each-ref', 'refs/remotes/'], TEST_CLONE),
    fetchHead: existsSync(join(gitDir, 'FETCH_HEAD')),
    config: readFileSync(join(gitDir, 'config')),
    hooks: readdirSync(join(gitDir, 'hooks')).sort(),
  };
}

describe('a coding job (spec 8, T13)', () => {
  let t: TestApp;

  const task = () => t.prisma.task.findFirstOrThrow();
  const run = () => t.prisma.run.findFirstOrThrow();
  const jobs = () =>
    t.prisma.workspaceJob.findMany({ orderBy: { createdAt: 'asc' } });
  const event = (id: string) =>
    t.prisma.webhookEvent.findUniqueOrThrow({ where: { id } });
  const bodies = (issue: TaskRef) =>
    t.issues.commentsOf(issue).map(({ body }) => body);
  const stops = (issue: TaskRef) =>
    bodies(issue).filter((body) => body.includes(CODE_STOP));
  const workingLabel = () =>
    t.issues.calls
      .filter(({ method }) => method === 'setWorkingLabel')
      .map(({ args }) => (args[1] ? 'on' : 'off'));
  const bareMain = () => fixtureGit(['rev-parse', 'main'], TEST_GIT_REMOTE);

  /** Issue `number` on `code-only`: run 1, "Ready to code", `ready-for-dev`. */
  async function readyToCode(number: number): Promise<TaskRef> {
    const issue = seedIssue(t, number, { labels: ['workflow: code-only'] });
    await deliver(t, issuesLabeled({ number, label: 'workflow: code-only' }));
    expect(await task()).toMatchObject({ status: 'ready-for-dev' });
    return issue;
  }

  /** The HEAD of each folder the job's end removes, read just before the removal. */
  function headsAtRemoval(): string[] {
    const worktrees = t.app.get(WorktreesService);
    const remove = worktrees.remove.bind(worktrees);
    const heads: string[] = [];
    vi.spyOn(worktrees, 'remove').mockImplementation((folder: string) => {
      heads.push(fixtureGit(['rev-parse', 'HEAD'], folder));
      return remove(folder);
    });
    return heads;
  }

  beforeAll(async () => {
    t = await startApp({
      documents: 'real',
      workspace: 'real',
      env: { WORKSPACE_SETUP_COMMAND: 'true' },
    });
  });
  beforeEach(async () => {
    await resetDatabase(t.prisma);
    t.issues.calls.length = 0;
    t.issues.setAccessLevel(HUMAN, 'approver');
    seedWorkflow(t.repo);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await t.app.close();
  });

  it('matrix A1: the hand-off, then the turn: sign, worktree at main, executing, the `code` stop, the folder removed', async () => {
    const issue = await readyToCode(91);
    const clone = cloneSnapshot();

    // The normal worker: the approval waits, one open row, no sign (the queued comment comes in T16).
    const approve = await deliver(t, commentNow(91, 9101, '/approve'));
    expect(approve).toMatchObject({ status: 'WAITING_WORKSPACE', attempts: 0 });
    expect(await jobs()).toMatchObject([
      {
        eventId: approve.id,
        folder: '91-run-1',
        queuedAt: null,
        startedAt: null,
        endedAt: null,
      },
    ]);
    expect(t.issues.reactionsOf(issue, '9101')).toEqual([]);
    expect(workingLabel()).toEqual([]);

    // The coding worker: the turn.
    const heads = headsAtRemoval();
    expect(await t.worker.drainCodingOnce()).toBe(1);

    expect(t.issues.reactionsOf(issue, '9101')).toEqual(['rocket']);
    expect(workingLabel()).toEqual(['on', 'off']);
    expect(t.issues.labelsOf(issue)).not.toContain('bot: working');
    expect(heads).toEqual([bareMain()]);
    expect(
      t.issues.calls.some(
        ({ method, args }) =>
          method === 'setStatusLabel' && args[1] === 'executing',
      ),
    ).toBe(true);
    expect(await run()).toMatchObject({
      stopStep: 'code',
      stopCause: 'step-not-built',
      statusBeforeStop: 'executing',
      stopEventId: approve.id,
    });
    expect(stops(issue)).toHaveLength(1);
    expect(stops(issue)[0]).toContain('(`step-not-built`)');
    expect(await event(approve.id)).toMatchObject({ status: 'FAILED' });
    expect(existsSync(join(TEST_WORKTREES, '91-run-1'))).toBe(false);
    const [row] = await jobs();
    expect(row).toMatchObject({
      outcome: 'ready',
      cause: null,
      worktree: 'removed',
      baseBranch: 'main',
      baseCommit: bareMain(),
      queuedAt: null,
      startedAt: expect.any(Date) as Date,
      endedAt: expect.any(Date) as Date,
      fetchMs: expect.any(Number) as number,
      worktreeMs: expect.any(Number) as number,
      setupMs: expect.any(Number) as number,
    });
    expect(bodies(issue).some((body) => body.includes('is coding'))).toBe(
      false,
    );
    expect(cloneSnapshot()).toEqual(clone);
    // The workspace is free again.
    expect(await t.prisma.workspace.findFirst()).toMatchObject({
      holderEventId: null,
    });
  });

  it('matrix A2: `/retry` → 🚀 on it, a new row, the same `code` stop as a new comment, no "nothing to approve"', async () => {
    const issue = await readyToCode(92);
    await deliver(t, commentNow(92, 9201, '/approve'));
    await t.worker.drainCodingOnce();
    expect(stops(issue)).toHaveLength(1);

    await deliver(t, commentNow(92, 9202, '/retry'));
    expect(t.issues.reactionsOf(issue, '9202')).toEqual(['rocket']);
    expect(await t.worker.drainCodingOnce()).toBe(1);

    const rows = await jobs();
    expect(rows).toHaveLength(2);
    expect(rows.map(({ outcome, worktree }) => [outcome, worktree])).toEqual([
      ['ready', 'removed'],
      ['ready', 'removed'],
    ]);
    expect(stops(issue)).toHaveLength(2);
    expect(bodies(issue).join('\n')).not.toContain('nothing to approve');
    expect(await task()).toMatchObject({ status: 'needs-human' });
    expect(await run()).toMatchObject({ stops: 2, stopStep: 'code' });
  });

  it('the same `/retry` while the job’s end still runs: a new row, the old one ended by its own pass, no queued comment', async () => {
    const issue = await readyToCode(93);
    const approve = await deliver(t, commentNow(93, 9301, '/approve'));
    const store = t.app.get(WorkspaceJobsStore);
    const end = store.end.bind(store);
    let entered!: () => void;
    let release!: () => void;
    const inEnd = new Promise<void>((resolve) => (entered = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(store, 'end').mockImplementationOnce(async (...args) => {
      entered();
      await held;
      return end(...args);
    });

    const coding = t.worker.drainCodingOnce();
    await inEnd;
    await deliver(t, commentNow(93, 9302, '/retry'));
    const during = await jobs();
    expect(
      during.map(({ startedAt, endedAt }) => [!!startedAt, !!endedAt]),
    ).toEqual([
      [true, false], // the first pass's row, its end held
      [false, false], // the hand-off of the re-run /approve
    ]);
    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
    });
    release();
    expect(await coding).toBe(2);

    const rows = await jobs();
    expect(rows.map(({ outcome, endedAt }) => [outcome, !!endedAt])).toEqual([
      ['ready', true],
      ['ready', true],
    ]);
    expect(rows[0].endedAt!.getTime()).toBeLessThanOrEqual(
      rows[1].startedAt!.getTime(),
    );
    expect(stops(issue)).toHaveLength(2);
    expect(bodies(issue).some((body) => body.includes('is coding'))).toBe(
      false,
    );
  });

  it('row 37: the `executing` label failing once → back in the queue, the next turn runs row 37, the same stop, one row', async () => {
    const issue = await readyToCode(94);
    const approve = await deliver(t, commentNow(94, 9401, '/approve'));
    t.issues.failNextOn(
      'setStatusLabel',
      new ProviderError('GitHub POST … → 503: Unavailable', 'transient', {
        status: 503,
      }),
    );

    await t.worker.drainCodingOnce();

    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 1,
    });
    expect(await task()).toMatchObject({ status: 'executing' });
    expect(stops(issue)).toEqual([]);
    const [open] = await jobs();
    expect(open).toMatchObject({ endedAt: null, outcome: null });
    expect(existsSync(join(TEST_WORKTREES, '94-run-1'))).toBe(true);

    await t.prisma.webhookEvent.update({
      where: { id: approve.id },
      data: { availableAt: new Date(Date.now() - 1) },
    });
    expect(await t.worker.drainCodingOnce()).toBe(1);

    expect(await jobs()).toMatchObject([
      { id: open.id, outcome: 'ready', worktree: 'removed' },
    ]);
    expect(stops(issue)).toHaveLength(1);
    expect(await run()).toMatchObject({ stops: 1, stopStep: 'code' });
    expect(await event(approve.id)).toMatchObject({ status: 'FAILED' });
  });
});

describe('two workers (spec 8, WG1)', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await startApp({
      grill: 'real',
      documents: 'real',
      workspace: 'real',
      env: { WORKSPACE_SETUP_COMMAND: 'sleep 2' },
    });
    t.issues.setAccessLevel(HUMAN, 'approver');
    seedWorkflow(t.repo);
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await t.app.close();
  });

  it('a Grill answer on another issue is answered while a job’s setup command runs', async () => {
    seedIssue(t, 95, { labels: ['workflow: code-only'] });
    await deliver(
      t,
      issuesLabeled({ number: 95, label: 'workflow: code-only' }),
    );
    await deliver(t, commentNow(95, 9501, '/approve'));
    const grilled = await askedRound1(t, 96);

    const setup = t.app.get(SetupCommandRunner);
    const runSetup = setup.run.bind(setup);
    let started!: () => void;
    const inSetup = new Promise<void>((resolve) => (started = resolve));
    let setupEnded: number | undefined;
    vi.spyOn(setup, 'run').mockImplementation(async (...args) => {
      started();
      try {
        return await runSetup(...args);
      } finally {
        setupEnded = Date.now();
      }
    });

    const coding = t.worker.drainCodingOnce();
    await inSetup;
    t.models.replyJson(grillAnswer({ confidence: 70, questions: 1 }));
    const answer = await deliver(t, commented(96, 9601, 'Q1: yes. Q2: no.'));
    const answered = Date.now();

    expect(answer).toMatchObject({ status: 'DONE' });
    expect(setupEnded).toBeUndefined();
    expect(botComments(t, grilled).at(-1)?.body).toContain('Question 1?');
    expect(await coding).toBe(1);
    expect(setupEnded).toBeGreaterThan(answered);
  });
});
