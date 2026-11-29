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
import { InterruptedError } from '../src/contracts/interrupted-error.js';
import { StepConfigError } from '../src/contracts/llm-error.js';
import { ProviderError } from '../src/contracts/provider-error.js';
import type { WebhookEvent } from '../src/generated/prisma/client.js';
import { SessionLeaseService } from '../src/workflow/session-lease.service.js';
import { startApp, type TestApp } from './app.js';
import { resetDatabase } from './db.js';
import { ScriptedStepHandler } from './fakes/scripted-step-handler.js';
import {
  HUMAN,
  issueCommentCreated,
  issuesLabeled,
  issuesUnlabeled,
} from './fixtures/github/payloads.js';
import {
  deliver,
  drainDueNow,
  seedIssue,
  seedWorkflow,
  store,
} from './router-helpers.js';

// Spec 8, plan T10 (WGW25): a final failure's stop is written while the job still holds the issue's lease, so an
// event of the same issue waiting for it can't take it first; the failure hook stays as the backup.
const lane = (number: number, label: string) =>
  issuesLabeled({ number, label: `workflow: ${label}` });
const comment = (number: number, commentId: number, body = 'my answers') =>
  issueCommentCreated({ number, commentId, body });
const transient = () =>
  new ProviderError('Google answered 503: overloaded', 'transient');

describe('a final failure stops the run inside the job (spec 8, WGW25)', () => {
  let t: TestApp;
  const grill = new ScriptedStepHandler();

  const run = () => t.prisma.run.findFirstOrThrow({ where: { endedAt: null } });
  const event = (id: string) =>
    t.prisma.webhookEvent.findUniqueOrThrow({ where: { id } });
  const bodies = (issue: TaskRef) =>
    t.issues.commentsOf(issue).map(({ body }) => body);

  /** Issue `number` on `full-sdd`, run 1 grilling (the Grill asked its questions). */
  async function grilling(number: number): Promise<TaskRef> {
    const issue = seedIssue(t, number, { labels: ['workflow: full-sdd'] });
    grill.answerNext({ type: 'ASKED' });
    expect(await deliver(t, lane(number, 'full-sdd'))).toMatchObject({
      status: 'DONE',
    });
    return issue;
  }

  beforeAll(async () => {
    t = await startApp({ grill });
  });
  beforeEach(async () => {
    await resetDatabase(t.prisma);
    t.issues.calls.length = 0;
    t.issues.setAccessLevel(HUMAN, 'approver');
    seedWorkflow(t.repo);
    grill.reset();
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await t.app.close();
  });

  it('a permanent error while another event of the issue is due → the stop and the sign off before the lease is released', async () => {
    const issue = await grilling(71);
    grill.then(async (context) => {
      await context.working();
      throw new StepConfigError('the grill skill is broken');
    });
    const first = await store(t, comment(71, 7101));
    const second = await store(t, comment(71, 7102, 'more answers'));
    // The failure hook can't claim the lease (the waiting event took it): the job must have done it all.
    const leases = t.app.get(SessionLeaseService);
    const real = leases.withLease.bind(leases);
    let calls = 0;
    vi.spyOn(leases, 'withLease').mockImplementation(
      (lease: Parameters<typeof real>[0], fn: Parameters<typeof real>[1]) =>
        ++calls === 2 ? Promise.resolve({ claimed: false }) : real(lease, fn),
    );

    await t.worker.drainOnce();

    expect(calls).toBeGreaterThanOrEqual(2);
    expect(await event(first.id)).toMatchObject({
      status: 'FAILED',
      attempts: 1,
    });
    expect(await run()).toMatchObject({
      stopStep: 'grill',
      stopCause: 'step-config',
      stopMessage: 'the grill skill is broken',
      stopEventId: first.id,
      stops: 1,
    });
    expect(await t.prisma.task.findFirstOrThrow()).toMatchObject({
      status: 'needs-human',
      shownStatus: 'needs-human',
    });
    expect(bodies(issue)).toHaveLength(1);
    expect(bodies(issue)[0]).toContain(
      '⚠️ **Run 1 stopped at step `grill`:** the grill skill is broken. (`step-config`)',
    );
    expect(t.issues.labelsOf(issue)).toContain('status: needs-human');
    expect(t.issues.labelsOf(issue)).not.toContain('bot: working');
    expect((await event(second.id)).status).not.toBe('PENDING');
  });

  it('a transient error on attempts 1 and 2 stops nothing; the third stops the run once', async () => {
    const issue = await grilling(72);
    for (let attempt = 0; attempt < 3; attempt++) grill.failNext(transient());

    const row = await deliver(t, comment(72, 7201));
    expect(row).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect(await run()).toMatchObject({ stoppedAt: null, stops: 0 });
    await drainDueNow(t);
    expect(await event(row.id)).toMatchObject({
      status: 'PENDING',
      attempts: 2,
    });
    expect(await run()).toMatchObject({ stoppedAt: null, stops: 0 });
    expect(bodies(issue)).toEqual([]);

    await drainDueNow(t);

    expect(await event(row.id)).toMatchObject({
      status: 'FAILED',
      attempts: 3,
    });
    expect(await run()).toMatchObject({
      stopCause: 'provider-error',
      stopMessage: 'Google answered 503: overloaded, after 3 attempts',
      stops: 1,
    });
    expect(bodies(issue)).toHaveLength(1);
  });

  it('an InterruptedError on the third attempt stops nothing: never a final failure (plan WP10)', async () => {
    const issue = await grilling(73);
    grill.failNext(transient());
    grill.failNext(transient());
    grill.failNext(
      new InterruptedError(
        'the setup command was stopped by SIGTERM, not by the bot',
      ),
    );

    const row = await deliver(t, comment(73, 7301));
    await drainDueNow(t);
    await drainDueNow(t);

    expect(await event(row.id)).toMatchObject({
      status: 'PENDING',
      attempts: 3,
    });
    expect(await run()).toMatchObject({ stoppedAt: null, stops: 0 });
    expect(bodies(issue)).toEqual([]);
  });

  it('a /retry that fails stops nothing (RL13)', async () => {
    const issue = await grilling(74);
    t.issues.failNextOn(
      'getTaskDetails',
      new ProviderError('GitHub GET issue → 404: Not Found', 'permanent'),
    );

    const row = await deliver(t, comment(74, 7401, '/retry'));

    expect(row).toMatchObject({ status: 'FAILED' });
    expect(await run()).toMatchObject({ stoppedAt: null, stops: 0 });
    expect(bodies(issue)).toEqual([]);
  });

  it('a stale event that fails stops nothing (plan P2)', async () => {
    const issue = seedIssue(t, 75, { labels: ['workflow: full-sdd'] });
    grill.answerNext({ type: 'ASKED' });
    await deliver(t, lane(75, 'full-sdd'));
    const postponed: WebhookEvent = await store(t, comment(75, 7501, 'hello'));
    await t.prisma.webhookEvent.update({
      where: { id: postponed.id },
      data: { availableAt: new Date(Date.now() + 3_600_000) },
    });
    t.issues.setHumanLabels(issue, ['workflow: spec-code']);
    grill.answerNext({ type: 'ASKED' });
    await deliver(
      t,
      issuesUnlabeled({ number: 75, label: 'workflow: full-sdd' }),
    );
    await t.prisma.task.updateMany({ data: { shownStatus: null } });
    t.issues.failNextOn(
      'setStatusLabel',
      new ProviderError('GitHub POST labels → 404', 'permanent'),
    );
    const before = bodies(issue).length;

    await drainDueNow(t);

    expect(await event(postponed.id)).toMatchObject({ status: 'FAILED' });
    expect(await run()).toMatchObject({ number: 2, stoppedAt: null, stops: 0 });
    expect(bodies(issue)).toHaveLength(before);
  });
});
