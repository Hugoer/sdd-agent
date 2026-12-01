// Spec 8 (WG10, WGW17, plan WP13, WP14): the only writer of `workspace_jobs`. The hand-off and the preparation run in
// the router's pass and assert the issue's session lease (as every per-issue table); the job's end runs after the pass
// and asserts the workspace lease (its holder ends its own job). Every end write is `… WHERE ended_at IS NULL`.
import { Injectable } from '@nestjs/common';
import type { Prisma, WorkspaceJob } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  SessionLeaseService,
  type HeldLease,
} from '../workflow/session-lease.service.js';
import { WORKSPACE_ID } from './workspace-lease.service.js';

/** WGW17's outcomes (spec 9 adds its own). */
export type JobOutcome =
  'ready' | 'dirty' | 'failed' | 'dropped' | 'ignored' | 'closed';

/** What the job's end did with the run's folder. */
export type WorktreeEnd = 'removed' | 'kept' | 'none';

export interface NewJob {
  taskId: string;
  runId: string;
  eventId: string;
  /** `42-run-2`. */
  folder: string;
}

/** WP24: who holds the queue for a hand-off. */
export interface QueueState {
  /** Approvals waiting before this one, not parked, whatever their `available_at`. */
  ahead: number;
  /** The job running or being started (named: its run), one that can't be named, or none. Never this event. */
  holder:
    { runId: string; externalRef: string; run: number } | 'unnamed' | null;
}

export interface QueuedJob {
  body: string;
  waitedForRunId: string | null;
  /** `owner/repo#12 run 1`; null when it can't be named. */
  waitedFor: string | null;
  ahead: number;
}

export interface PreparedJob {
  baseBranch: string;
  baseCommit: string;
  fetchMs: number;
  worktreeMs: number;
  setupMs: number | null;
  envFile: boolean;
  /** WGW9: as configured, its exit code (null: none ran, or the time ran out), its last lines blanked and scanned. */
  setupCommand: string | null;
  setupExitCode: number | null;
  setupOutput: string | null;
}

@Injectable()
export class WorkspaceJobsStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly leases: SessionLeaseService,
  ) {}

  /** WGW17: the event's open row (the newest, if a `/retry` opened a second before the first one ended). */
  openRow(eventId: string): Promise<WorkspaceJob | null> {
    return this.prisma.workspaceJob.findFirst({
      where: { eventId, endedAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * WP24: whether a hand-off has to wait, and for whom: a live workspace holder other than this event (its event
   * `PROCESSING`, or not an event at all, like the smoke; the lease not expired), else another `PROCESSING` event with
   * an open row (a coding pass between its claim and its take), and the approvals ahead.
   */
  async queue(eventId: string, receivedAt: Date): Promise<QueueState> {
    const [lease] = await this.prisma.$queryRaw<
      {
        run_id: string | null;
        run: number | null;
        external_ref: string | null;
      }[]
    >`
      SELECT r.id AS run_id, r.number AS run, t.external_ref
      FROM workspace w
      LEFT JOIN webhook_events e ON e.id = w.holder_event_id
      LEFT JOIN LATERAL (
        SELECT run_id FROM workspace_jobs
        WHERE event_id = w.holder_event_id AND ended_at IS NULL
        ORDER BY created_at DESC LIMIT 1
      ) j ON true
      LEFT JOIN tasks t ON t.id = w.holder_task_id
      LEFT JOIN runs r ON r.id = COALESCE(j.run_id, t.current_run_id)
      WHERE w.id = ${WORKSPACE_ID} AND w.holder_event_id IS NOT NULL
        AND w.holder_event_id <> ${eventId}::uuid AND w.expires_at > now()
        AND (e.id IS NULL OR e.status = 'PROCESSING')`;
    const [starting] = lease
      ? []
      : await this.prisma.$queryRaw<
          { run_id: string; run: number; external_ref: string }[]
        >`
          SELECT j.run_id, r.number AS run, t.external_ref
          FROM workspace_jobs j
          JOIN webhook_events e ON e.id = j.event_id
          JOIN runs r ON r.id = j.run_id
          JOIN tasks t ON t.id = j.task_id
          WHERE j.ended_at IS NULL AND e.status = 'PROCESSING' AND e.id <> ${eventId}::uuid
          ORDER BY j.created_at LIMIT 1`;
    const [{ ahead }] = await this.prisma.$queryRaw<{ ahead: number }[]>`
      SELECT count(*)::int AS ahead FROM webhook_events
      WHERE status = 'WAITING_WORKSPACE' AND parked_at IS NULL
        AND received_at < ${receivedAt} AND id <> ${eventId}::uuid`;
    const found = lease ?? starting;
    const holder: QueueState['holder'] = !found
      ? null
      : found.run_id !== null &&
          found.run !== null &&
          found.external_ref !== null
        ? {
            runId: found.run_id,
            run: found.run,
            externalRef: found.external_ref,
          }
        : 'unnamed';
    return { ahead, holder };
  }

  /** WP28: the event already had a queue entry that ended (a `/retry` re-queued the same `/approve`). */
  async hasEnded(eventId: string): Promise<boolean> {
    const ended = await this.prisma.workspaceJob.findFirst({
      where: { eventId, endedAt: { not: null } },
      select: { id: true },
    });
    return ended !== null;
  }

  /** WGW14, D13's first transaction: the queued comment stored with the wait, once per row. */
  queued(
    lease: HeldLease,
    jobId: string,
    queued: QueuedJob,
  ): Promise<WorkspaceJob> {
    return this.write(lease, async (tx) => {
      await tx.$executeRaw`
        UPDATE workspace_jobs
        SET queued_at = now(), queued_body = ${queued.body}, queued_post_state = 'PENDING_POST',
            waited_for_run_id = ${queued.waitedForRunId}::uuid, waited_for = ${queued.waitedFor},
            ahead = ${queued.ahead}
        WHERE id = ${jobId}::uuid AND queued_post_state IS NULL`;
      return tx.workspaceJob.findUniqueOrThrow({ where: { id: jobId } });
    });
  }

  /** D13's second transaction: the queued comment posted. */
  async queuedPosted(
    lease: HeldLease,
    jobId: string,
    commentId: string,
  ): Promise<void> {
    await this.write(lease, (tx) =>
      tx.workspaceJob.update({
        where: { id: jobId },
        data: { queuedPostState: 'POSTED', queuedCommentId: commentId },
      }),
    );
  }

  /** The approval reached the queue: a new row (WP13). */
  create(lease: HeldLease, job: NewJob): Promise<WorkspaceJob> {
    return this.write(lease, (tx) => tx.workspaceJob.create({ data: job }));
  }

  /** The turn took the workspace: `started_at` on the first pass only; the wait since `queued_at`, when it had one. */
  start(
    lease: HeldLease,
    jobId: string,
  ): Promise<{ first: boolean; waitedMs: number | null }> {
    return this.write(lease, async (tx) => {
      const first =
        (await tx.$executeRaw`
          UPDATE workspace_jobs SET started_at = now()
          WHERE id = ${jobId}::uuid AND started_at IS NULL`) === 1;
      const [row] = await tx.$queryRaw<{ waited_ms: number | null }[]>`
        SELECT (extract(epoch FROM started_at - queued_at) * 1000)::int AS waited_ms
        FROM workspace_jobs WHERE id = ${jobId}::uuid`;
      return { first, waitedMs: row?.waited_ms ?? null };
    });
  }

  /** What preparing found (the latest pass's, when a pass is retried). */
  async prepared(
    lease: HeldLease,
    jobId: string,
    job: PreparedJob,
  ): Promise<void> {
    await this.write(lease, (tx) =>
      tx.workspaceJob.update({ where: { id: jobId }, data: job }),
    );
  }

  /**
   * WGW12, WP25: at the run's end (the cancel's job, under the session lease), the run's open rows whose approval was
   * dropped, or that never took the workspace; a row a coding pass is still finishing is left to that pass.
   */
  async drop(
    lease: HeldLease,
    runId: string,
    worktree: WorktreeEnd,
  ): Promise<number> {
    return this.write(
      lease,
      (tx) => tx.$executeRaw`
        UPDATE workspace_jobs j
        SET ended_at = now(), outcome = 'dropped', worktree = ${worktree}
        FROM webhook_events e
        WHERE e.id = j.event_id AND j.run_id = ${runId}::uuid AND j.ended_at IS NULL
          AND ((e.status = 'IGNORED' AND e.ignore_reason = 'run-ended') OR j.started_at IS NULL)`,
    );
  }

  /**
   * WGW12: the run's end dropped an approval that was waiting (its `processed_at` is the run's `ended_at`, one
   * transaction), so the run-ended comment says so; the same answer on every call.
   */
  async droppedByEnd(runId: string): Promise<boolean> {
    const [{ found }] = await this.prisma.$queryRaw<{ found: boolean }[]>`
      SELECT EXISTS (
        SELECT 1 FROM workspace_jobs j
        JOIN webhook_events e ON e.id = j.event_id
        JOIN runs r ON r.id = j.run_id
        WHERE j.run_id = ${runId}::uuid AND e.status = 'IGNORED' AND e.ignore_reason = 'run-ended'
          AND e.processed_at = r.ended_at
      ) AS found`;
    return found;
  }

  /**
   * WGW19, WP14: the job's end, only while `holderEventId` holds the workspace lease and the row is open; false when
   * nothing changed (ended already, or the lease lost).
   */
  async end(
    holderEventId: string,
    jobId: string,
    end: { outcome: JobOutcome; cause: string | null; worktree: WorktreeEnd },
  ): Promise<boolean> {
    const changed = await this.prisma.$executeRaw`
      UPDATE workspace_jobs
      SET ended_at = now(), outcome = ${end.outcome}, cause = ${end.cause}, worktree = ${end.worktree}
      WHERE id = ${jobId}::uuid AND ended_at IS NULL
        AND EXISTS (
          SELECT 1 FROM workspace
          WHERE id = ${WORKSPACE_ID} AND holder_event_id = ${holderEventId}::uuid
        )`;
    return changed === 1;
  }

  private write<T>(
    lease: HeldLease,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.prisma.$transaction(async (tx) => {
      await this.leases.assertHeld(tx, lease);
      return work(tx);
    });
  }
}
