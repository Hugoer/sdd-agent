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
import type { WebhookEvent } from '../src/generated/prisma/client.js';
import { RouterService } from '../src/workflow/router.service.js';
import { runEndedMarker } from '../src/workflow/workflow-comments.js';
import { WAITING_DROPPED_LINE } from '../src/workspace/workspace.handler.js';
import { startApp, waitFor, type TestApp } from './app.js';
import { resetDatabase } from './db.js';
import { commentNow } from './documents-helpers.js';
import {
  HUMAN,
  issuesLabeled,
  issuesUnlabeled,
} from './fixtures/github/payloads.js';
import { deliver, seedIssue, seedWorkflow, store } from './router-helpers.js';

// Spec 8, plan T17: a run that ends, closes or stops while its approval waits (WGW12, WGW13, WG12, rows 38–40, plan
// WP3, WP7, WP25), on the git fixture with the real `workspace` handler.

const CODE_STOP = 'stopped at step `code`';

describe('a run that ends, closes or stops while its approval waits (spec 8, T17)', () => {
  let t: TestApp;

  const run = (number = 1) =>
    t.prisma.run.findFirstOrThrow({ where: { number } });
  const event = (id: string) =>
    t.prisma.webhookEvent.findUniqueOrThrow({ where: { id } });
  const rowsOf = (eventId: string) =>
    t.prisma.workspaceJob.findMany({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
    });
  const bodies = (issue: TaskRef) =>
    t.issues.commentsOf(issue).map(({ body }) => body);

  async function readyToCode(number: number): Promise<TaskRef> {
    const issue = seedIssue(t, number, { labels: ['workflow: code-only'] });
    await deliver(t, issuesLabeled({ number, label: 'workflow: code-only' }));
    return issue;
  }

  async function handOff(number: number): Promise<WebhookEvent> {
    const row = await deliver(
      t,
      commentNow(number, number * 100 + 1, '/approve'),
    );
    expect(row).toMatchObject({ status: 'WAITING_WORKSPACE' });
    return row;
  }

  /** Another event of the issue fails for good while the approval waits (row 28): the run stops. */
  async function stoppedByAnother(number: number): Promise<WebhookEvent> {
    t.issues.failNextOn(
      'postComment',
      new ProviderError(
        'GitHub POST comment → 422: Unprocessable',
        'permanent',
        { status: 422 },
      ),
    );
    const failed = await deliver(
      t,
      commentNow(number, number * 100 + 2, '/refresh'),
    );
    expect(failed).toMatchObject({ status: 'FAILED' });
    expect(await run()).toMatchObject({ stoppedAt: expect.any(Date) as Date });
    return failed;
  }

  /** The cancel: the lane label removed. */
  async function cancel(issue: TaskRef, number: number): Promise<void> {
    t.issues.setHumanLabels(issue, []);
    await deliver(t, issuesUnlabeled({ number, label: 'workflow: code-only' }));
  }

  const endedComment = async (issue: TaskRef, runNumber = 1) => {
    const { id } = await run(runNumber);
    return bodies(issue).find((body) => body.startsWith(runEndedMarker(id)));
  };

  beforeAll(async () => {
    t = await startApp({ documents: 'real' });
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

  it('WGW12: the lane label removed → the run-ended comment with the line, the approval dropped with the run, its row `dropped`, never started', async () => {
    const issue = await readyToCode(81);
    const approve = await handOff(81);

    await cancel(issue, 81);

    expect(await endedComment(issue)).toContain(`\n\n${WAITING_DROPPED_LINE}`);
    const dropped = await event(approve.id);
    expect(dropped).toMatchObject({
      status: 'IGNORED',
      ignoreReason: 'run-ended',
    });
    expect(dropped.processedAt).toEqual((await run()).endedAt);
    expect(await rowsOf(approve.id)).toMatchObject([
      {
        outcome: 'dropped',
        worktree: 'none',
        endedAt: expect.any(Date) as Date,
      },
    ]);
    expect(await t.worker.drainCodingOnce()).toBe(0);
  });

  it('a restart (lane swap) → the "replaced" comment with the line, then the new run starts', async () => {
    const issue = await readyToCode(82);
    const approve = await handOff(82);
    t.issues.setHumanLabels(issue, ['workflow: spec-code']);

    await deliver(
      t,
      issuesLabeled({ number: 82, label: 'workflow: spec-code' }),
    );

    const ended = await endedComment(issue);
    expect(ended).toContain('was replaced by run 2');
    expect(ended).toContain(WAITING_DROPPED_LINE);
    expect(await event(approve.id)).toMatchObject({
      status: 'IGNORED',
      ignoreReason: 'run-ended',
    });
    expect(await rowsOf(approve.id)).toMatchObject([{ outcome: 'dropped' }]);
    // Run 2's first comment (its stop at the unbuilt `grill`) comes after the run-ended comment.
    const all = bodies(issue);
    expect(all.indexOf(ended!)).toBeLessThan(all.length - 1);
    expect(await run(2)).toMatchObject({ lane: 'spec-code' });
  });

  it('row 39: a cancel while the coding worker holds the approval before its router call → silent, the row `dropped`', async () => {
    const issue = await readyToCode(83);
    const approve = await handOff(83);
    const router = t.app.get(RouterService);
    const route = router.route.bind(router);
    let entered!: () => void;
    let release!: () => void;
    const inPass = new Promise<void>((resolve) => (entered = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(router, 'route').mockImplementationOnce(async (...args) => {
      entered();
      await held;
      return route(...args);
    });

    const coding = t.worker.drainCodingOnce();
    await inPass;
    await cancel(issue, 83);
    const before = bodies(issue).length;
    release();
    await coding;

    expect(await endedComment(issue)).not.toContain(WAITING_DROPPED_LINE);
    expect(await event(approve.id)).toMatchObject({
      status: 'IGNORED',
      ignoreReason: 'run-ended',
    });
    expect(await rowsOf(approve.id)).toMatchObject([{ outcome: 'dropped' }]);
    expect(bodies(issue)).toHaveLength(before);
  });

  it('row 38: the issue closed while its approval waits → at its turn the `issue-closed` stop; reopened, `/retry` → the job', async () => {
    const issue = await readyToCode(84);
    const approve = await handOff(84);
    t.issues.setOpen(issue, false);

    await t.worker.drainCodingOnce();

    expect(bodies(issue).at(-1)).toContain(
      '**Run 1 stopped at step `workspace`:** this issue was closed while its approval waited for the workspace. ' +
        'Reopen it first. (`issue-closed`)',
    );
    expect(await rowsOf(approve.id)).toMatchObject([
      { outcome: 'closed', cause: 'issue-closed' },
    ]);

    t.issues.setOpen(issue, true);
    await deliver(t, commentNow(84, 8403, '/retry'));
    expect(await t.worker.drainCodingOnce()).toBe(1);

    expect(bodies(issue).at(-1)).toContain(CODE_STOP);
    expect((await rowsOf(approve.id)).map(({ outcome }) => outcome)).toEqual([
      'closed',
      'ready',
    ]);
  });

  it('WG12, row 40: the run stopped by another event while the approval waits → parked silently, the row open; `/retry` → the failed event again, then the job', async () => {
    const issue = await readyToCode(85);
    const approve = await handOff(85);
    const failed = await stoppedByAnother(85);
    const before = bodies(issue).length;

    expect(await t.worker.drainCodingOnce()).toBe(1);

    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      parkedAt: expect.any(Date) as Date,
    });
    expect(bodies(issue)).toHaveLength(before);
    expect(await rowsOf(approve.id)).toMatchObject([
      { endedAt: null, outcome: null },
    ]);
    expect(await t.worker.drainCodingOnce()).toBe(0);

    await deliver(t, commentNow(85, 8503, '/retry'));

    expect(await event(failed.id)).not.toMatchObject({ status: 'FAILED' });
    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      parkedAt: null,
    });
    expect(await t.worker.drainCodingOnce()).toBe(1);
    expect(bodies(issue).at(-1)).toContain(CODE_STOP);
    expect(await rowsOf(approve.id)).toMatchObject([{ outcome: 'ready' }]);
  });

  it('a `/retry` between the router’s park and the coding worker’s status write → the approval isn’t left parked', async () => {
    const issue = await readyToCode(86);
    const approve = await handOff(86);
    await stoppedByAnother(86);
    const router = t.app.get(RouterService);
    const route = router.route.bind(router);
    let parked!: () => void;
    let release!: () => void;
    const afterPark = new Promise<void>((resolve) => (parked = resolve));
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.spyOn(router, 'route').mockImplementationOnce(async (...args) => {
      const result = await route(...args);
      parked();
      await held;
      return result;
    });

    const coding = t.worker.drainCodingOnce();
    await afterPark;
    expect(await event(approve.id)).toMatchObject({
      status: 'PROCESSING',
      parkedAt: expect.any(Date) as Date,
    });
    await deliver(t, commentNow(86, 8603, '/retry'));
    expect(await event(approve.id)).toMatchObject({
      status: 'PROCESSING',
      parkedAt: null,
    });
    release();
    await coding;
    await waitFor(
      async () => (await event(approve.id)).status !== 'PROCESSING',
    );
    while ((await t.worker.drainCodingOnce()) > 0);

    expect(await event(approve.id)).toMatchObject({ parkedAt: null });
    expect(bodies(issue).at(-1)).toContain(CODE_STOP);
    expect(await rowsOf(approve.id)).toMatchObject([{ outcome: 'ready' }]);
  });

  it('a `/retry` received before the stop releases nothing; a restart drops a parked approval', async () => {
    const issue = await readyToCode(87);
    const approve = await handOff(87);
    await stoppedByAnother(87);
    await t.worker.drainCodingOnce();
    expect(await event(approve.id)).toMatchObject({
      parkedAt: expect.any(Date) as Date,
    });

    // Received before the stop (RLW3: the bot's receipt counts, not the comment's time): refused, nothing released.
    const early = await store(t, commentNow(87, 8703, '/retry'));
    const { stoppedAt } = await run();
    await t.prisma.webhookEvent.update({
      where: { id: early.id },
      data: { receivedAt: new Date(stoppedAt!.getTime() - 1) },
    });
    const before = bodies(issue).length;
    await t.worker.drainOnce();
    expect(bodies(issue)).toHaveLength(before + 1);
    expect(bodies(issue).at(-1)).toContain('was written before run 1 stopped');
    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
      parkedAt: expect.any(Date) as Date,
    });

    t.issues.setHumanLabels(issue, ['workflow: spec-code']);
    await deliver(
      t,
      issuesLabeled({ number: 87, label: 'workflow: spec-code' }),
    );

    expect(await event(approve.id)).toMatchObject({
      status: 'IGNORED',
      ignoreReason: 'run-ended',
    });
    expect(await rowsOf(approve.id)).toMatchObject([{ outcome: 'dropped' }]);
    expect(await endedComment(issue)).toContain(WAITING_DROPPED_LINE);
  });

  it('WP7: an approval that showed the sign went back to the queue; its run cancelled → the cancel takes the sign down, the kept folder recorded', async () => {
    const issue = await readyToCode(88);
    const approve = await handOff(88);
    t.issues.failNextOn(
      'setStatusLabel',
      new ProviderError('GitHub POST … → 503: Unavailable', 'transient', {
        status: 503,
      }),
    );
    await t.worker.drainCodingOnce();
    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
    });
    expect(t.issues.labelsOf(issue)).toContain('bot: working');

    await cancel(issue, 88);

    expect(t.issues.labelsOf(issue)).not.toContain('bot: working');
    expect(await t.prisma.task.findFirstOrThrow()).toMatchObject({
      workingEventId: null,
    });
    expect(await rowsOf(approve.id)).toMatchObject([
      { outcome: 'dropped', worktree: 'kept' },
    ]);
    expect(await endedComment(issue)).toContain(WAITING_DROPPED_LINE);
  });
});
