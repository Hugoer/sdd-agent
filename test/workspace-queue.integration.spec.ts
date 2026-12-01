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
import { WorkspaceJobsStore } from '../src/workspace/workspace-jobs.store.js';
import { WorkspaceLeaseService } from '../src/workspace/workspace-lease.service.js';
import { startApp, waitFor, type TestApp } from './app.js';
import { resetDatabase } from './db.js';
import { commentNow, commentUrl } from './documents-helpers.js';
import { HUMAN, issuesLabeled } from './fixtures/github/payloads.js';
import {
  deliver,
  drainDueNow,
  seedIssue,
  seedWorkflow,
} from './router-helpers.js';

// Spec 8, plan T16: the queued comment (WG2, WGW14, plan WP4, WP24, WP28, WP32), on the git fixture with the real
// `workspace` handler; `sleep 2` keeps a job on the workspace long enough for approvals to queue behind it.

const QUEUED = 'sdd-agent:workspace-queued:';
const CODE_STOP = 'stopped at step `code`';

describe('the queued comment (spec 8, T16)', () => {
  let t: TestApp;

  const queuedOf = (issue: TaskRef) =>
    t.issues
      .commentsOf(issue)
      .map(({ body }) => body)
      .filter((body) => body.includes(QUEUED));
  const textOf = (body: string) => body.split('\n').slice(1).join('\n');
  const rowsOf = (eventId: string) =>
    t.prisma.workspaceJob.findMany({
      where: { eventId },
      orderBy: { createdAt: 'asc' },
    });
  const event = (id: string) =>
    t.prisma.webhookEvent.findUniqueOrThrow({ where: { id } });

  /** Issue `number` on `code-only`: "Ready to code", `ready-for-dev`. */
  async function readyToCode(number: number): Promise<TaskRef> {
    const issue = seedIssue(t, number, { labels: ['workflow: code-only'] });
    await deliver(t, issuesLabeled({ number, label: 'workflow: code-only' }));
    return issue;
  }

  /** Its `/approve` through the normal worker: handed off, waiting. */
  async function handOff(
    number: number,
    commentId: number,
  ): Promise<WebhookEvent> {
    const row = await deliver(t, commentNow(number, commentId, '/approve'));
    expect(row).toMatchObject({ status: 'WAITING_WORKSPACE' });
    return row;
  }

  /**
   * Another issue's approval as the coding worker holds it: its event `PROCESSING`, its row open; with `lease`, the
   * workspace taken for it too (its job running), else between the claim and the take.
   */
  async function holding(
    number: number,
    lease: boolean,
  ): Promise<WebhookEvent> {
    await readyToCode(number);
    const approve = await handOff(number, number * 100 + 1);
    await t.prisma.webhookEvent.update({
      where: { id: approve.id },
      data: { status: 'PROCESSING', attempts: 1 },
    });
    if (lease) {
      const [row] = await rowsOf(approve.id);
      expect(
        await t.app
          .get(WorkspaceLeaseService)
          .claim({ eventId: approve.id, taskId: row.taskId }),
      ).toBe(true);
    }
    return approve;
  }

  beforeAll(async () => {
    t = await startApp({
      documents: 'real',
      env: { WORKSPACE_SETUP_COMMAND: 'sleep 2' },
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

  it('two approvals behind a running job: one comment each naming it, the second "1 more approval is ahead"; a second `/approve` while waiting → "already approved"; the jobs in received order, never two at once', async () => {
    const first = await readyToCode(61);
    const second = await readyToCode(62);
    const third = await readyToCode(63);
    const a1 = await handOff(61, 6101);
    // The first didn't have to wait: no comment.
    expect(queuedOf(first)).toEqual([]);

    const coding = t.worker.drainCodingOnce();
    await waitFor(() =>
      t.prisma.workspace.findFirst({ where: { holderEventId: a1.id } }),
    );
    const a2 = await handOff(62, 6201);
    const a3 = await handOff(63, 6301);
    await deliver(t, commentNow(62, 6202, '/approve'));
    let passes = await coding;
    while (passes < 3) passes += await t.worker.drainCodingOnce();

    expect(queuedOf(second).map(textOf)).toEqual([
      `⏳ [Your \`/approve\`](${commentUrl(62, 6201)}) counts. The bot codes one issue at a time and is coding #61 ` +
        "now. This issue's code starts right after it, so there's nothing to do.",
    ]);
    expect(queuedOf(third).map(textOf)).toEqual([
      `⏳ [Your \`/approve\`](${commentUrl(63, 6301)}) counts. The bot codes one issue at a time and is coding #61 ` +
        "now; 1 more approval is ahead of this one. This issue's code starts by itself, so there's nothing to do.",
    ]);
    // The second /approve while #62 waited: spec 7's reply, no second queued comment.
    expect(
      t.issues
        .commentsOf(second)
        .map(({ body }) => body)
        .some(
          (body) =>
            body.includes('changes nothing') &&
            body.includes('is already approved'),
        ),
    ).toBe(true);
    const [r1] = await rowsOf(a1.id);
    const [r2] = await rowsOf(a2.id);
    const [r3] = await rowsOf(a3.id);
    expect(r1).toMatchObject({ queuedAt: null, ahead: null, outcome: 'ready' });
    expect(r2).toMatchObject({
      queuedAt: expect.any(Date) as Date,
      waitedFor: 'test-owner/test-repo#61 run 1',
      waitedForRunId: r1.runId,
      ahead: 0,
      queuedPostState: 'POSTED',
      outcome: 'ready',
    });
    expect(r3).toMatchObject({
      ahead: 1,
      waitedFor: 'test-owner/test-repo#61 run 1',
    });
    // Received order, one job at a time.
    expect(r1.endedAt!.getTime()).toBeLessThanOrEqual(r2.startedAt!.getTime());
    expect(r2.endedAt!.getTime()).toBeLessThanOrEqual(r3.startedAt!.getTime());
    for (const issue of [first, second, third])
      expect(
        t.issues
          .commentsOf(issue)
          .filter(({ body }) => body.includes(CODE_STOP)),
      ).toHaveLength(1);
  }, 30_000);

  it('a crash between the stored comment and its post → posted once on the retry; a crash after the post → not posted again (marker)', async () => {
    await holding(64, true);
    const issue = await readyToCode(65);
    t.issues.failNextOn(
      'postComment',
      new ProviderError('GitHub POST comment → 502', 'transient'),
    );

    const approve = await deliver(t, commentNow(65, 6501, '/approve'));

    expect(approve).toMatchObject({ status: 'PENDING' });
    expect(queuedOf(issue)).toEqual([]);
    expect((await rowsOf(approve.id))[0]).toMatchObject({
      queuedPostState: 'PENDING_POST',
    });
    await drainDueNow(t);
    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
    });
    expect(queuedOf(issue)).toHaveLength(1);
    expect(await rowsOf(approve.id)).toMatchObject([
      { queuedPostState: 'POSTED' },
    ]);

    // A crash after the post, before its second transaction: the retry finds it by its marker.
    const other = await readyToCode(66);
    const store = t.app.get(WorkspaceJobsStore);
    vi.spyOn(store, 'queuedPosted').mockRejectedValueOnce(
      new Error('the database went away'),
    );
    const again = await deliver(t, commentNow(66, 6601, '/approve'));
    expect(again).toMatchObject({ status: 'PENDING' });
    expect(queuedOf(other)).toHaveLength(1);
    await drainDueNow(t);
    expect(queuedOf(other)).toHaveLength(1);
    expect(await rowsOf(again.id)).toMatchObject([
      { queuedPostState: 'POSTED' },
    ]);
  });

  it('the way back after a crash between the claim and the take: a comment only when the entry had none', async () => {
    await holding(67, true);
    // Two entries that waited, each with its comment posted.
    const waited = await readyToCode(68);
    const a68 = await handOff(68, 6801);
    expect(queuedOf(waited)).toHaveLength(1);
    await t.prisma.workspace.updateMany({
      data: { holderEventId: null, holderTaskId: null, expiresAt: null },
    });
    const free = await readyToCode(69);
    const a69 = await handOff(69, 6901);
    // The workspace is free, but #68 waits ahead of #69: #69 gets its comment too ("1 approval is ahead").
    expect(queuedOf(free)).toHaveLength(1);
    await t.prisma.webhookEvent.updateMany({
      where: { id: { in: [a68.id, a69.id] } },
      data: { status: 'PROCESSING', attempts: 1 },
    });

    expect(await t.worker.resetInterrupted()).toBe(3);
    await t.worker.drainOnce();

    expect(await event(a68.id)).toMatchObject({ status: 'WAITING_WORKSPACE' });
    expect(queuedOf(waited)).toHaveLength(1);
    expect(queuedOf(free)).toHaveLength(1);
    expect(await rowsOf(a68.id)).toHaveLength(1);
  });

  it('an approval that never waited gets its comment the first time it does, on its way back after a crash', async () => {
    const issue = await readyToCode(70);
    const approve = await handOff(70, 7001);
    expect(queuedOf(issue)).toEqual([]);
    // After the restart: the crashed claim's event is PENDING again (the startup reset, WP1), and the new app's
    // coding worker has taken another approval meanwhile.
    await holding(71, true);
    await t.prisma.webhookEvent.update({
      where: { id: approve.id },
      data: { status: 'PENDING', attempts: 1 },
    });

    await t.worker.drainOnce();

    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
    });
    expect(queuedOf(issue).map(textOf)).toEqual([
      `⏳ [Your \`/approve\`](${commentUrl(70, 7001)}) counts. The bot codes one issue at a time and is coding #71 ` +
        "now. This issue's code starts right after it, so there's nothing to do.",
    ]);
    expect(await rowsOf(approve.id)).toHaveLength(1);
  });

  it('WP24: a coding pass between its claim and its take (no lease yet) → a comment naming it', async () => {
    await holding(72, false);
    const issue = await readyToCode(73);

    await handOff(73, 7301);

    expect(queuedOf(issue).map(textOf)).toEqual([
      expect.stringContaining('is coding #72 now. This issue'),
    ]);
  });

  it('WP32: an older approval in a short wait (its issue busy) → the younger one waits behind it: "1 approval is ahead"', async () => {
    await readyToCode(74);
    const older = await handOff(74, 7401);
    await t.prisma.webhookEvent.update({
      where: { id: older.id },
      data: { availableAt: new Date(Date.now() + 5_000) },
    });
    const issue = await readyToCode(75);

    await handOff(75, 7501);

    expect(queuedOf(issue).map(textOf)).toEqual([
      `⏳ [Your \`/approve\`](${commentUrl(75, 7501)}) counts. The bot codes one issue at a time; 1 approval is ` +
        "ahead of this one. This issue's code starts by itself, so there's nothing to do.",
    ]);
    // The older one keeps its place: the coding worker takes nothing until it is due.
    expect(await t.worker.drainCodingOnce()).toBe(0);
  });

  it('WP28: the `/approve` re-queued by `/retry` waits → "Run 1 continues after …", no link', async () => {
    const issue = await readyToCode(76);
    await handOff(76, 7601);
    expect(await t.worker.drainCodingOnce()).toBe(1);
    expect(
      t.issues.commentsOf(issue).filter(({ body }) => body.includes(CODE_STOP)),
    ).toHaveLength(1);
    await holding(77, true);

    await deliver(t, commentNow(76, 7602, '/retry'));

    expect(queuedOf(issue).map(textOf)).toEqual([
      "⏳ Run 1 continues after the bot's current coding job (#77). This issue's code starts right after it, so " +
        "there's nothing to do.",
    ]);
  });
});
