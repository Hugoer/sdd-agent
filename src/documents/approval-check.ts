// Spec 7 "`/approve`" (R2, D10, SPW5; plan P7, P15, P26): the verdict on an `/approve` is a pure function of what the
// gate read; the gate reads the waiting document (by status), whether this event already approved a document of the
// run, and one `getComment` (none for the go-signal, which has no text).
import { Inject, Injectable } from '@nestjs/common';
import {
  ISSUE_PROVIDER,
  type IssueProvider,
} from '../contracts/issue-provider.js';
import type { TaskDocument } from '../generated/prisma/client.js';
import type {
  ApprovalVerdict,
  RouterIgnoreReason,
} from '../workflow/decide.js';
import type {
  ApprovalGate,
  GateContext,
  NoRunContext,
} from '../workflow/step-handler.registry.js';
import { nothingWaitsReply } from './document-comments.js';
import { DocumentPosts } from './document-posts.js';
import { documentText } from './document-text.js';
import { DocumentsStore } from './documents.store.js';

export type WaitingDocument = Pick<
  TaskDocument,
  'kind' | 'approvedAt' | 'postedAt' | 'deletedAt'
>;

/**
 * The spec's table, in its order: this event already asked (spec 14, a retry: its approval posts the stored
 * question, UAW2) → valid; this event's own approval (a retry) → valid, or `done` when it approved an earlier
 * document of the run; then already approved, written before the document's comment (GitHub's second: the same
 * second counts), deleted, empty; then (spec 14, UA5) written before the bot's last question about the version while
 * it is open, the same second counting too. The go-signal checks only the time and the approval.
 */
export function approvalVerdict(
  waiting: WaitingDocument,
  approve: { createdAt: Date },
  comment: { body: string } | null,
  thisEventApproved: 'waiting' | 'earlier' | null,
  thisEventAsked: boolean,
  lastQuestion: { postedAt: Date } | null,
): ApprovalVerdict {
  if (thisEventAsked) return 'valid';
  if (thisEventApproved === 'waiting') return 'valid';
  if (thisEventApproved === 'earlier') return 'done';
  if (waiting.approvedAt) return 'already-approved';
  if (!waiting.postedAt || approve.createdAt < waiting.postedAt)
    return 'before-document';
  if (waiting.kind === 'go-signal') return 'valid';
  if (!comment || waiting.deletedAt) return 'deleted';
  if (documentText(comment.body) === '') return 'empty';
  return lastQuestion && approve.createdAt < lastQuestion.postedAt
    ? 'before-question'
    : 'valid';
}

/**
 * Spec 13 (BFW6, plan FP12): an `/approve` in `ready-for-dev` with nothing waiting (every approval is in): `done`
 * when this event made the run's last approval (a retried `/approve`), else `already-approved`.
 */
export function everyApprovalInVerdict(
  lastApproved: Pick<TaskDocument, 'approveEventId'>,
  eventId: string,
): ApprovalVerdict {
  return lastApproved.approveEventId === eventId ? 'done' : 'already-approved';
}

const COMMANDS = {
  APPROVE: 'approve',
  REFRESH: 'refresh',
  RESTORE: 'restore',
} as const;

/** The gate DocumentsModule registers with spec 5's registry (plan P7, P26). */
@Injectable()
export class DocumentsGate implements ApprovalGate {
  constructor(
    @Inject(ISSUE_PROVIDER) private readonly issues: IssueProvider,
    private readonly store: DocumentsStore,
    private readonly posts: DocumentPosts,
  ) {}

  /**
   * Row 5 (plan P7, P36): an `/approve`, `/refresh` or `/restore` on an issue with no run gets one reply, and a
   * `document_actions` row with no run, counted with the other wasted actions. Spec 14 (plan UP21): an `/approve`
   * that already asked (a retry after the run ended) gets only its question.
   */
  async replyWithoutRun(context: NoRunContext): Promise<RouterIgnoreReason> {
    const { input, lanes } = context;
    if (await this.posts.replayQuestion(context)) return 'approve-asked';
    if (
      input.type !== 'APPROVE' &&
      input.type !== 'REFRESH' &&
      input.type !== 'RESTORE'
    )
      throw new Error(
        `approval gate: no reply without a run for ${input.type}`,
      );
    const command = COMMANDS[input.type];
    const action = `${command}-refused` as const;
    await this.posts.answer(
      context,
      {
        documentId: null,
        action,
        result: 'no-run',
        replyBody: nothingWaitsReply(
          command,
          input.comment,
          'no-run',
          null,
          lanes,
        ),
      },
      `/${command} refused (no-run)`,
    );
    return action;
  }

  async verdict(context: GateContext): Promise<ApprovalVerdict> {
    const { input, run, status, lease, task } = context;
    if (input.type !== 'APPROVE')
      throw new Error(`approval gate: a ${input.type} event`);
    const waiting = await this.store.waiting(run.id, status, null);
    if (!waiting) {
      // Spec 13 (BFW6): every approval is in. Spec 8 (row 37, plan WP8): `executing` is answered the same way, and
      // with no approved document it is `already-approved`, never a throw (the router keeps only `done` there).
      const last =
        status === 'ready-for-dev' || status === 'executing'
          ? await this.store.lastApproved(run.id)
          : null;
      if (!last) {
        if (status === 'executing') return 'already-approved';
        throw new Error(
          `approval gate: run ${run.number} has no waiting document in ${status}`,
        );
      }
      return everyApprovalInVerdict(last, lease.eventId);
    }
    const approved = await this.store.approvedByEvent(run.id, lease.eventId);
    const thisEvent =
      approved.length === 0
        ? null
        : approved.some(({ id }) => id === waiting.id)
          ? 'waiting'
          : 'earlier';
    const comment =
      waiting.kind === 'go-signal' || !waiting.commentId
        ? null
        : await this.issues.getComment(task.ref, waiting.commentId);
    const asked = await this.store.actionFor('approve-asked', input.comment.id);
    return approvalVerdict(
      waiting,
      input.comment,
      comment,
      thisEvent,
      asked !== null,
      asked ? null : await this.openQuestion(context, waiting),
    );
  }

  /**
   * Spec 14 (UA5, UAW9): the version's last question while it is open (`asked_commit` set). One stored but not
   * posted yet (its event waits to be retried) is posted first, so this `/approve` is judged against a posted time.
   */
  private async openQuestion(
    context: GateContext,
    waiting: TaskDocument,
  ): Promise<{ postedAt: Date } | null> {
    if (!waiting.askedCommit) return null;
    let question = await this.store.lastQuestion(waiting.id);
    if (question?.replyPostState === 'PENDING_POST') {
      await this.posts.postReply(context, question);
      question = await this.store.lastQuestion(waiting.id);
    }
    return question?.replyPostedAt
      ? { postedAt: question.replyPostedAt }
      : null;
  }
}
