// Spec 8 (WGW3, WGW19, WGW24, WGW27, plan WP1, WP10, WP13, WP14): the coding worker's hooks. `take` claims the
// workspace lease for an approval's turn, `finish` ends its job when the pass was final (the row's outcome, the run's
// folder removed or kept), then releases the lease; `abort` stops the running command on shutdown.
import { Injectable, Logger } from '@nestjs/common';
import type {
  CodingJobHooks,
  CodingPassEnd,
} from '../events/coding-job-hooks.js';
import type { WebhookEvent } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { issueTag } from '../workflow/task.service.js';
import { SetupCommandRunner } from './setup-command.js';
import {
  WORKSPACE_ID,
  WorkspaceLeaseService,
  type LeaseHold,
} from './workspace-lease.service.js';
import {
  WorkspaceJobsStore,
  type JobOutcome,
  type WorktreeEnd,
} from './workspace-jobs.store.js';
import { WorktreesService } from './worktrees.service.js';

/** WP13: what the handler records in a pass; `finish` takes it over what the pass left. */
export type PassRecord =
  /** It returned `WS_CLAIMED`: handed to the Coder. */
  | { outcome: 'ready' }
  | { outcome: 'dirty'; cause: string }
  /** A setup stop (T14). */
  | { outcome: 'failed'; cause: string };

export interface JobEndingInput {
  record: PassRecord | null;
  /** The event's final status. */
  status: 'DONE' | 'IGNORED' | 'FAILED';
  ignoreReason: string | null;
  /** The run's stop cause when this event stopped it (and it is still stopped), else null. */
  stopCause: string | null;
}

/** WGW17, WP13: the row's outcome and cause. */
export function jobEnding(input: JobEndingInput): {
  outcome: JobOutcome;
  cause: string | null;
} {
  const { record } = input;
  if (record)
    return {
      outcome: record.outcome,
      cause: record.outcome === 'ready' ? null : record.cause,
    };
  if (input.stopCause !== null)
    return input.stopCause === 'issue-closed'
      ? { outcome: 'closed', cause: 'issue-closed' }
      : { outcome: 'failed', cause: input.stopCause };
  if (input.status === 'IGNORED')
    return {
      outcome: input.ignoreReason === 'run-ended' ? 'dropped' : 'ignored',
      cause: null,
    };
  if (input.status === 'FAILED')
    return { outcome: 'failed', cause: 'internal-error' };
  // DONE with nothing recorded: the turn never reached the workspace step.
  return { outcome: 'ignored', cause: null };
}

/**
 * WP13: the coding pass in progress (one at a time, WG1): its job row, as `take` found it, and what the handler
 * recorded. The handler reads and writes it; `finish` takes it.
 */
@Injectable()
export class CodingPass {
  private current: {
    eventId: string;
    jobId: string | null;
    record: PassRecord | null;
  } | null = null;

  begin(eventId: string, jobId: string | null): void {
    this.current = { eventId, jobId, record: null };
  }

  /** The pass's job row; a turn without a take is a bug. */
  jobOf(eventId: string): string | null {
    return this.of(eventId).jobId;
  }

  /** The handler made the row itself (none was open at the take). */
  setJob(eventId: string, jobId: string): void {
    this.of(eventId).jobId = jobId;
  }

  record(eventId: string, record: PassRecord): void {
    this.of(eventId).record = record;
  }

  /** The pass is over: what it holds, or null when it isn't this event's. */
  end(
    eventId: string,
  ): { jobId: string | null; record: PassRecord | null } | null {
    const current = this.current;
    this.current = null;
    return current?.eventId === eventId ? current : null;
  }

  private of(eventId: string) {
    if (this.current?.eventId !== eventId)
      throw new Error(`no coding pass in progress for event ${eventId}`);
    return this.current;
  }
}

@Injectable()
export class WorkspaceJobHooks implements CodingJobHooks {
  private readonly logger = new Logger(WorkspaceJobHooks.name);
  private hold: LeaseHold | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly leases: WorkspaceLeaseService,
    private readonly jobs: WorkspaceJobsStore,
    private readonly worktrees: WorktreesService,
    private readonly setup: SetupCommandRunner,
    private readonly pass: CodingPass,
  ) {}

  /** WGW3, WP11: the lease for the event the loop already claimed; its open row is the pass's job. */
  async take(event: WebhookEvent): Promise<boolean> {
    const job = await this.jobs.openRow(event.id);
    const hold = await this.leases.hold({
      eventId: event.id,
      taskId: job?.taskId ?? null,
    });
    if (!hold) return false;
    this.hold = hold;
    this.pass.begin(event.id, job?.id ?? null);
    return true;
  }

  /** WGW19: a final pass ends its job (the folder, then the row); every pass releases the lease. */
  async finish(event: WebhookEvent, end: CodingPassEnd): Promise<void> {
    const pass = this.pass.end(event.id);
    try {
      if (end.final && pass?.jobId)
        await this.endJob(event.id, pass.jobId, pass.record, end.status);
    } finally {
      const hold = this.hold;
      this.hold = null;
      await hold?.release();
    }
  }

  /** WGW27: the running command stopped; the pass then ends with an InterruptedError. */
  abort(): void {
    this.setup.abort();
  }

  /** WP1: the workspace lease's holder, for the startup reset. */
  async interrupted(): Promise<string | null> {
    const row = await this.prisma.workspace.findUnique({
      where: { id: WORKSPACE_ID },
      select: { holderEventId: true },
    });
    return row?.holderEventId ?? null;
  }

  private async endJob(
    eventId: string,
    jobId: string,
    record: PassRecord | null,
    status: 'DONE' | 'IGNORED' | 'FAILED',
  ): Promise<void> {
    const job = await this.prisma.workspaceJob.findUniqueOrThrow({
      where: { id: jobId },
      include: {
        task: { select: { externalRef: true } },
        run: {
          select: {
            number: true,
            stoppedAt: true,
            stopEventId: true,
            stopCause: true,
          },
        },
      },
    });
    if (job.endedAt) return;
    const { ignoreReason } = await this.prisma.webhookEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: { ignoreReason: true },
    });
    const stoppedHere =
      job.run.stoppedAt !== null && job.run.stopEventId === eventId;
    const ending = jobEnding({
      record,
      status,
      ignoreReason,
      stopCause: stoppedHere ? job.run.stopCause : null,
    });
    const label = `${issueTag(job.task.externalRef)} run ${job.run.number}`;
    const worktree = await this.leaveFolder(
      job.folder,
      label,
      // WP30: a folder the setup command changed says so.
      record?.outcome === 'failed' && record.cause === 'workspace-setup-changed'
        ? 'setup changed files'
        : 'uncommitted changes',
    );
    await this.jobs.end(eventId, jobId, { ...ending, worktree });
  }

  /** WGW19: the run's folder removed when it is a clean worktree (never `--force`), else kept. */
  private async leaveFolder(
    name: string,
    label: string,
    keptBecause: string,
  ): Promise<WorktreeEnd> {
    const folder = this.worktrees.folderPath(name);
    const state = await this.worktrees.state(folder);
    switch (state.kind) {
      case 'none':
        return 'none';
      case 'missing':
        await this.worktrees.clearEntry(folder);
        return 'none';
      case 'not-a-worktree':
        this.logger.log(
          `${label}: folder ${name} left as it is (not one of the clone's worktrees)`,
        );
        return 'none';
      case 'changed':
        this.logger.log(`${label}: worktree ${name} kept (${keptBecause})`);
        return 'kept';
      case 'clean':
        if (await this.worktrees.remove(folder)) {
          this.logger.log(`${label}: worktree ${name} removed`);
          return 'removed';
        }
        this.logger.warn(
          `${label}: worktree ${name} kept (git refused to remove it)`,
        );
        return 'kept';
    }
  }
}
