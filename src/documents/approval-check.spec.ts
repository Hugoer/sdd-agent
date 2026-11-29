import { describe, expect, it } from 'vitest';
import {
  approvalVerdict,
  DocumentsGate,
  everyApprovalInVerdict,
  type WaitingDocument,
} from './approval-check.js';
import { DOCUMENT_END, DOCUMENT_START } from './document-text.js';

const POSTED = new Date('2026-11-22T10:00:00Z');
const spec = (over: Partial<WaitingDocument> = {}): WaitingDocument => ({
  kind: 'spec',
  approvedAt: null,
  postedAt: POSTED,
  deletedAt: null,
  ...over,
});
const at = (seconds: number) => ({
  createdAt: new Date(POSTED.getTime() + seconds * 1000),
});
const body = (text: string) => ({
  body: `<!-- sdd-agent:spec:x -->\n**Spec v1**\n\n${DOCUMENT_START}\n${text}\n${DOCUMENT_END}\n\n---\n<sub>Model</sub>`,
});

describe('approvalVerdict (spec "`/approve`", the verdict table)', () => {
  it('valid: after the comment, not approved, the comment there with text', () => {
    expect(
      approvalVerdict(spec(), at(5), body('# Spec'), null, false, null),
    ).toBe('valid');
  });

  it('the same second as the document counts (GitHub’s timestamps have one-second resolution)', () => {
    expect(
      approvalVerdict(spec(), at(0), body('# Spec'), null, false, null),
    ).toBe('valid');
  });

  it('this event already approved the waiting document (a retry) → valid, whatever else holds', () => {
    expect(
      approvalVerdict(
        spec({ approvedAt: POSTED }),
        at(-5),
        null,
        'waiting',
        false,
        null,
      ),
    ).toBe('valid');
  });

  it('this event approved an earlier document of the run → done (P27)', () => {
    expect(
      approvalVerdict(spec(), at(5), body('x'), 'earlier', false, null),
    ).toBe('done');
  });

  it('approved by another event → already-approved', () => {
    expect(
      approvalVerdict(
        spec({ approvedAt: POSTED }),
        at(5),
        body('x'),
        null,
        false,
        null,
      ),
    ).toBe('already-approved');
  });

  it('written before the comment was created, or before it was posted → before-document', () => {
    expect(approvalVerdict(spec(), at(-1), body('x'), null, false, null)).toBe(
      'before-document',
    );
    expect(
      approvalVerdict(
        spec({ postedAt: null }),
        at(5),
        body('x'),
        null,
        false,
        null,
      ),
    ).toBe('before-document');
  });

  it('the comment gone, or a deletion recorded → deleted', () => {
    expect(approvalVerdict(spec(), at(5), null, null, false, null)).toBe(
      'deleted',
    );
    expect(
      approvalVerdict(
        spec({ deletedAt: POSTED }),
        at(5),
        body('x'),
        null,
        false,
        null,
      ),
    ).toBe('deleted');
  });

  it('nothing between the markers, or an empty comment → empty', () => {
    expect(
      approvalVerdict(spec(), at(5), body('  \n '), null, false, null),
    ).toBe('empty');
    expect(
      approvalVerdict(spec(), at(5), { body: '' }, null, false, null),
    ).toBe('empty');
  });

  it('the go-signal: only the time and the approval count; deleted still counts', () => {
    const goSignal = spec({ kind: 'go-signal' });
    expect(approvalVerdict(goSignal, at(5), null, null, false, null)).toBe(
      'valid',
    );
    expect(approvalVerdict(goSignal, at(-1), null, null, false, null)).toBe(
      'before-document',
    );
    expect(
      approvalVerdict(
        { ...goSignal, approvedAt: POSTED },
        at(5),
        null,
        null,
        false,
        null,
      ),
    ).toBe('already-approved');
  });
});

describe('approvalVerdict: the bot’s question (spec 14, UA5, UAW2)', () => {
  const asked = (seconds: number) => ({
    postedAt: new Date(POSTED.getTime() + seconds * 1000),
  });

  it('written before the open question was posted → before-question', () => {
    expect(
      approvalVerdict(spec(), at(5), body('x'), null, false, asked(10)),
    ).toBe('before-question');
  });

  it('the same second as the question counts → valid; after it → valid', () => {
    expect(
      approvalVerdict(spec(), at(10), body('x'), null, false, asked(10)),
    ).toBe('valid');
    expect(
      approvalVerdict(spec(), at(11), body('x'), null, false, asked(10)),
    ).toBe('valid');
  });

  it('a closed question (the gate passes none) → valid', () => {
    expect(approvalVerdict(spec(), at(5), body('x'), null, false, null)).toBe(
      'valid',
    );
  });

  it('this event’s own question (a retry) → valid, whatever else holds', () => {
    expect(
      approvalVerdict(
        spec({ deletedAt: POSTED, approvedAt: POSTED }),
        at(-5),
        null,
        'earlier',
        true,
        asked(10),
      ),
    ).toBe('valid');
  });

  it('spec 7’s verdicts come first: deleted, empty, already approved, before the document', () => {
    expect(approvalVerdict(spec(), at(5), null, null, false, asked(10))).toBe(
      'deleted',
    );
    expect(
      approvalVerdict(spec(), at(5), body(' '), null, false, asked(10)),
    ).toBe('empty');
    expect(
      approvalVerdict(
        spec({ approvedAt: POSTED }),
        at(5),
        body('x'),
        null,
        false,
        asked(10),
      ),
    ).toBe('already-approved');
    expect(
      approvalVerdict(spec(), at(-1), body('x'), null, false, asked(10)),
    ).toBe('before-document');
  });
});

describe('everyApprovalInVerdict (spec 13 BFW6, plan FP12: ready-for-dev, nothing waits)', () => {
  it("done when this event made the run's last approval (a retried /approve)", () => {
    expect(everyApprovalInVerdict({ approveEventId: 'ev-1' }, 'ev-1')).toBe(
      'done',
    );
  });

  it('already-approved for any other event, also one that approved only an earlier document (the Spec)', () => {
    // The last approved document is the Plan (by ev-2); ev-1 approved the Spec before.
    expect(everyApprovalInVerdict({ approveEventId: 'ev-2' }, 'ev-1')).toBe(
      'already-approved',
    );
  });
});

describe('DocumentsGate.verdict in executing (spec 8, row 37, plan WP8)', () => {
  /** The gate with a store that has nothing waiting and the given last approved document. */
  const gate = (last: { approveEventId: string } | null) =>
    new DocumentsGate(
      null as never,
      {
        waiting: () => Promise.resolve(null),
        lastApproved: () => Promise.resolve(last),
      } as never,
      null as never,
    );
  const context = (
    status: 'executing' | 'ready-for-dev',
    eventId = 'ev-1',
  ) => ({
    task: {
      id: 'task-1',
      ref: { platform: 'GITHUB' as const, id: '1', externalRef: 'o/r#1' },
    },
    run: {
      id: 'run-1',
      number: 1,
      lane: 'code-only' as const,
      grillSkip: false,
      startEventReceivedAt: POSTED,
    },
    input: {
      type: 'APPROVE' as const,
      deliveryId: 'd-1',
      receivedAt: POSTED,
      sender: 'hugo',
      task: { platform: 'GITHUB' as const, id: '1', externalRef: 'o/r#1' },
      comment: { id: 'c-1', body: '/approve', createdAt: POSTED },
    },
    lease: { taskId: 'task-1', eventId },
    status,
  });

  it("done when this event made the run's last approval: the /approve re-run after /retry of the code stop", async () => {
    await expect(
      gate({ approveEventId: 'ev-1' }).verdict(context('executing') as never),
    ).resolves.toBe('done');
  });

  it('already-approved for another /approve, and when nothing is approved: never a throw', async () => {
    await expect(
      gate({ approveEventId: 'ev-2' }).verdict(context('executing') as never),
    ).resolves.toBe('already-approved');
    await expect(
      gate(null).verdict(context('executing') as never),
    ).resolves.toBe('already-approved');
  });

  it('ready-for-dev with nothing approved still throws (unchanged)', async () => {
    await expect(
      gate(null).verdict(context('ready-for-dev') as never),
    ).rejects.toThrow('has no waiting document in ready-for-dev');
  });
});
