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
