// Spec 8 (WGW3, plan WP15): the one coding-job lease, a single `workspace` row. Claimed with one statement, renewed
// every third of WORKSPACE_LEASE_SECONDS while held, released by its holder. Built in T8 for the smoke (Hugo's
// choice, 2026-11-29); the coding worker's hooks use it from T13.
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** The workspace row's id (spec "Owned tables"). */
export const WORKSPACE_ID = 'coding';

export interface LeaseHolder {
  /** The coding pass's `webhook_events.id`, or the smoke's random id (WP26). */
  eventId: string;
  /** The holder's task; null for the smoke. */
  taskId: string | null;
}

/** A held lease: renewed by a timer until released. */
export interface LeaseHold {
  readonly holder: LeaseHolder;
  /** Stops the renewal and frees the row, if this holder still has it. */
  release(): Promise<void>;
}

@Injectable()
export class WorkspaceLeaseService {
  private readonly logger = new Logger(WorkspaceLeaseService.name);
  private readonly seconds: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<Env, true>,
  ) {
    this.seconds = config.get('WORKSPACE_LEASE_SECONDS', { infer: true });
  }

  /**
   * WGW3, WP15: one `INSERT … ON CONFLICT DO UPDATE … WHERE <free>`, so no row needs seeding. Free when nobody
   * holds it, it expired, the same holder asks again (a retried pass), or the holder is a `webhook_events` row
   * that isn't `PROCESSING` (after a `kill -9`). A holder that isn't an event row (the smoke) is free only once
   * expired. False when a live job holds it.
   */
  async claim(holder: LeaseHolder): Promise<boolean> {
    const changed = await this.prisma.$executeRaw`
      INSERT INTO workspace (id, holder_event_id, holder_task_id, taken_at, expires_at)
      VALUES (${WORKSPACE_ID}, ${holder.eventId}::uuid, ${holder.taskId}::uuid, now(),
              now() + ${this.seconds} * interval '1 second')
      ON CONFLICT (id) DO UPDATE SET
        holder_event_id = EXCLUDED.holder_event_id,
        holder_task_id = EXCLUDED.holder_task_id,
        taken_at = EXCLUDED.taken_at,
        expires_at = EXCLUDED.expires_at
      WHERE workspace.holder_event_id IS NULL
         OR workspace.expires_at <= now()
         OR workspace.holder_event_id = EXCLUDED.holder_event_id
         OR EXISTS (
              SELECT 1 FROM webhook_events e
              WHERE e.id = workspace.holder_event_id AND e.status <> 'PROCESSING'
            )`;
    return changed === 1;
  }

  /** Pushes the expiry out again; false when this holder lost the lease. */
  async renew(holderEventId: string): Promise<boolean> {
    const changed = await this.prisma.$executeRaw`
      UPDATE workspace SET expires_at = now() + ${this.seconds} * interval '1 second'
      WHERE id = ${WORKSPACE_ID} AND holder_event_id = ${holderEventId}::uuid`;
    return changed === 1;
  }

  /** Frees the row, only for its holder (a later holder's lease is never touched). */
  async release(holderEventId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE workspace SET holder_event_id = NULL, holder_task_id = NULL, taken_at = NULL, expires_at = NULL
      WHERE id = ${WORKSPACE_ID} AND holder_event_id = ${holderEventId}::uuid`;
  }

  /** Claims it and renews it every third of the lease while held; null when a live job holds it. */
  async hold(holder: LeaseHolder): Promise<LeaseHold | null> {
    if (!(await this.claim(holder))) return null;
    const timer = setInterval(
      () => {
        this.renew(holder.eventId).then(
          (kept) => {
            if (!kept)
              this.logger.warn(
                `workspace lease of ${holder.eventId} lost before its release`,
              );
          },
          (error: unknown) =>
            this.logger.warn(
              `workspace lease of ${holder.eventId} not renewed: ${error instanceof Error ? error.message : String(error)}`,
            ),
        );
      },
      (this.seconds * 1000) / 3,
    );
    timer.unref();
    return {
      holder,
      release: async () => {
        clearInterval(timer);
        await this.release(holder.eventId);
      },
    };
  }
}
