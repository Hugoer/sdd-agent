import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TaskRef } from '../src/contracts/issue-provider.js';
import { startApp, type TestApp } from './app.js';
import { resetDatabase } from './db.js';
import { commentNow } from './documents-helpers.js';
import { ScriptedStepHandler } from './fakes/scripted-step-handler.js';
import { HUMAN, issuesLabeled } from './fixtures/github/payloads.js';
import {
  deliver,
  drainDueNow,
  seedIssue,
  seedWorkflow,
} from './router-helpers.js';

// Spec 8, plan T11: the hand-off's plumbing (WGW1, row 21, row 37, plan WP8, WP9), with a scripted `workspace`
// handler and no coding drain (the real handler and the job: test/workspace-job.integration.spec.ts).
describe('the hand-off to the coding worker (spec 8, T11)', () => {
  let t: TestApp;
  const workspace = new ScriptedStepHandler();

  const task = () => t.prisma.task.findFirstOrThrow();
  const run = () => t.prisma.run.findFirstOrThrow();
  const event = (id: string) =>
    t.prisma.webhookEvent.findUniqueOrThrow({ where: { id } });
  const bodies = (issue: TaskRef) =>
    t.issues.commentsOf(issue).map(({ body }) => body);

  /** Issue `number` on `code-only`: run 1, "Ready to code" posted, `ready-for-dev`. */
  async function readyToCode(number: number): Promise<TaskRef> {
    const issue = seedIssue(t, number, { labels: ['workflow: code-only'] });
    await deliver(t, issuesLabeled({ number, label: 'workflow: code-only' }));
    expect(await task()).toMatchObject({ status: 'ready-for-dev' });
    return issue;
  }

  beforeAll(async () => {
    t = await startApp({ documents: 'real', workspace });
  });
  beforeEach(async () => {
    await resetDatabase(t.prisma);
    t.issues.calls.length = 0;
    t.issues.setAccessLevel(HUMAN, 'approver');
    seedWorkflow(t.repo);
    workspace.reset();
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('row 21: WS_QUEUED → WAITING_WORKSPACE, attempts 0, not processed, no sign; the handler had no turn', async () => {
    const issue = await readyToCode(81);
    workspace.answerNext({ type: 'WS_QUEUED' });

    const row = await deliver(t, commentNow(81, 8101, '/approve'));

    expect(row).toMatchObject({
      status: 'WAITING_WORKSPACE',
      attempts: 0,
      processedAt: null,
      parkedAt: null,
      workingStartedAt: null,
    });
    expect(
      workspace.calls.map(({ op, workspaceTurn }) => ({ op, workspaceTurn })),
    ).toEqual([{ op: 'claim', workspaceTurn: false }]);
    expect(await task()).toMatchObject({ status: 'ready-for-dev' });
    expect(t.issues.labelsOf(issue)).not.toContain('bot: working');
    expect(t.issues.reactionsOf(issue, '8101')).toEqual([]);
    // The normal worker never takes it again: it waits for the coding worker (T12).
    await drainDueNow(t);
    expect(await event(row.id)).toMatchObject({ status: 'WAITING_WORKSPACE' });
    expect(workspace.calls).toHaveLength(1);
  });

  it('row 37: the /approve re-run after /retry of the `code` stop → ready-for-dev, then the claim; no "nothing to approve"', async () => {
    const issue = await readyToCode(82);
    workspace.answerNext({ type: 'WS_CLAIMED' });
    const approve = await deliver(t, commentNow(82, 8201, '/approve'));
    // WS_CLAIMED → executing → the `code` step, not built yet: the run stops at `code`.
    expect(approve).toMatchObject({ status: 'FAILED' });
    expect(await run()).toMatchObject({
      stopStep: 'code',
      stopCause: 'step-not-built',
      statusBeforeStop: 'executing',
      stopEventId: approve.id,
    });
    workspace.answerNext({ type: 'WS_QUEUED' });

    await deliver(t, commentNow(82, 8202, '/retry'));
    await drainDueNow(t);

    expect(await event(approve.id)).toMatchObject({
      status: 'WAITING_WORKSPACE',
    });
    expect(await task()).toMatchObject({ status: 'ready-for-dev' });
    expect(workspace.calls.map(({ op, status }) => ({ op, status }))).toEqual([
      { op: 'claim', status: 'ready-for-dev' },
      { op: 'claim', status: 'ready-for-dev' },
    ]);
    expect(bodies(issue).join('\n')).not.toContain('nothing to approve');
  });

  it('row 36: another /approve in executing keeps its reply, word for word', async () => {
    const issue = await readyToCode(83);
    workspace.answerNext({ type: 'WS_CLAIMED' });
    await deliver(t, commentNow(83, 8301, '/approve'));
    // The stop at `code` lifted by hand: the run writing the code.
    await t.prisma.run.updateMany({
      data: { stoppedAt: null, statusBeforeStop: null },
    });
    await t.prisma.task.updateMany({
      data: { status: 'executing', shownStatus: 'executing' },
    });

    const row = await deliver(t, commentNow(83, 8302, '/approve'));

    expect(row).toMatchObject({ status: 'IGNORED' });
    expect(bodies(issue).at(-1)).toContain(
      'has nothing to approve: run 1 is writing the code',
    );
    expect(workspace.calls).toHaveLength(1);
  });
});
