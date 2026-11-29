import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { InterruptedError } from '../contracts/interrupted-error.js';
import { LlmError } from '../contracts/llm-error.js';
import { ProviderError } from '../contracts/provider-error.js';
import type { WebhookEvent } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CodingJobHooks, CodingPassEnd } from './coding-job-hooks.js';
import type { EventProcessor, ProcessResult } from './event-processor.js';
import {
  BACKOFF_MS,
  isFinalFailure,
  isPermanentFailure,
  MAX_ATTEMPTS,
} from './failure-rule.js';

const POLL_INTERVAL_MS = 1_000;
const MAX_ERROR_LENGTH = 2_000;

/**
 * Processes stored events one at a time, oldest first (spec 1, W3):
 * PENDING → PROCESSING → DONE | IGNORED | FAILED. Spec 8 (WG1, WGW24): and, beside it, the coding worker, one coding
 * pass at a time: WAITING_WORKSPACE → PROCESSING → DONE | IGNORED | FAILED, or back to WAITING_WORKSPACE.
 */
@Injectable()
export class EventsWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(EventsWorker.name);
  private timer?: NodeJS.Timeout;
  private stopping = false;
  private currentTick: Promise<void> = Promise.resolve();
  private processor: EventProcessor | undefined;
  /** Spec 13 (plan FP13): the processor's recovery hook, run once by the first tick of either loop. */
  private recovery: Promise<void> | undefined;
  /** Spec 8 (plan WP10): the coding worker's hooks; none → no coding loop. */
  private codingHooks: CodingJobHooks | undefined;
  private codingTimer?: NodeJS.Timeout;
  private currentCodingTick: Promise<void> = Promise.resolve();

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Spec 2, AW5 / plan P1: the module that owns processing registers itself (in its onModuleInit), so
   * `src/events` imports no feature module. Exactly one: a second registration is a wiring mistake.
   */
  registerProcessor(processor: EventProcessor): void {
    if (this.processor) {
      throw new Error(
        'EventsWorker: an event processor is already registered; exactly one module may register one',
      );
    }
    this.processor = processor;
  }

  /**
   * Spec 8 (WGW24, plan WP10): WorkspaceModule registers the coding worker's hooks (in its onModuleInit). Exactly
   * one: a second registration is a wiring mistake. None → no coding loop (the startup line says so).
   */
  registerCodingHooks(hooks: CodingJobHooks): void {
    if (this.codingHooks) {
      throw new Error(
        'EventsWorker: coding job hooks are already registered; exactly one module may register them',
      );
    }
    this.codingHooks = hooks;
  }

  async onApplicationBootstrap(): Promise<void> {
    this.logProcessor();
    await this.resetInterrupted();
    this.schedule(0);
    if (this.codingHooks) this.scheduleCoding(0);
  }

  /** The app does not start without a processor: events would be claimed and never decided. */
  protected requireProcessor(): EventProcessor {
    if (!this.processor) {
      throw new Error(
        'EventsWorker: no event processor registered; the module that processes events must call ' +
          'EventsWorker.registerProcessor() in its onModuleInit',
      );
    }
    return this.processor;
  }

  /** Spec 5 matrix "Startup": the log names the registered processor (after requireProcessor's check). */
  protected logProcessor(): void {
    this.logger.log(
      `event processor: ${this.requireProcessor().constructor.name}`,
    );
    // Spec 8 (plan WP30): next to it, the coding worker's hooks.
    this.logger.log(
      `coding worker: ${this.codingHooks ? this.codingHooks.constructor.name : 'none registered'}`,
    );
  }

  /**
   * Stop claiming, let the current event finish (runs before Prisma disconnects). Spec 8 (WGW27): the coding
   * worker doesn't wait for its job: its running command is stopped, and the pass puts its event back.
   */
  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    clearTimeout(this.codingTimer);
    this.codingHooks?.abort();
    await Promise.all([this.currentTick, this.currentCodingTick]);
  }

  /**
   * PROCESSING rows at startup come from a crash: make them claimable again. Spec 8 (plan WP1): the coding job's
   * approval (the workspace lease's holder) goes straight back to its queue, but only while still `PROCESSING`
   * (a crash after its final status leaves it as it is); every other row becomes `PENDING` as before.
   */
  async resetInterrupted(): Promise<number> {
    const holder = (await this.codingHooks?.interrupted()) ?? null;
    let back = 0;
    if (holder) {
      ({ count: back } = await this.prisma.webhookEvent.updateMany({
        where: { id: holder, status: 'PROCESSING' },
        data: { status: 'WAITING_WORKSPACE' },
      }));
      if (back > 0)
        this.logger.warn(
          'the interrupted coding job: its approval back in the coding queue',
        );
    }
    const { count } = await this.prisma.webhookEvent.updateMany({
      where: { status: 'PROCESSING' },
      data: { status: 'PENDING' },
    });
    if (count > 0) this.logger.warn(`reset ${count} interrupted event(s)`);
    return count + back;
  }

  /**
   * Spec 13 (BFW10, plan FP13): the processor's recovery hook, once, before the first claim; a processor without
   * one starts as before. An error it throws is logged: a recovery never blocks events.
   */
  protected async recover(): Promise<void> {
    try {
      await this.requireProcessor().recover?.();
    } catch (error) {
      this.logger.error(
        `recovery hook failed, the worker starts anyway: ${messageOf(error)}`,
      );
    }
  }

  /** Claims and processes due events back to back until none is left; returns how many. */
  async drainOnce(): Promise<number> {
    let processed = 0;
    let event: WebhookEvent | null;
    while (!this.stopping && (event = await this.claimNext())) {
      await this.handle(event);
      processed++;
    }
    return processed;
  }

  private schedule(delayMs: number): void {
    if (this.stopping) return;
    // setTimeout chain: the next tick is scheduled only after this one ends.
    this.timer = setTimeout(() => {
      this.currentTick = this.tick();
    }, delayMs);
  }

  private async tick(): Promise<void> {
    try {
      // Spec 8: either loop's first tick runs the recovery hook; both wait for it before their first claim.
      await (this.recovery ??= this.recover());
      await this.drainOnce();
    } catch (error) {
      this.logger.error(`tick failed, retrying next tick: ${messageOf(error)}`);
    } finally {
      this.schedule(POLL_INTERVAL_MS);
    }
  }

  /**
   * Spec 8 (WG1, WGW2, plan WP11, WP12, WP32): coding passes back to back until the head of the queue isn't due.
   * The head is the oldest approval not parked; while it waits a short while (its issue busy, a retry's delay),
   * nothing younger is taken. A pass is claimed (`PROCESSING`), then the workspace taken: a refusal puts the event
   * back unchanged and ends the drain. Returns how many passes ran.
   */
  async drainCodingOnce(): Promise<number> {
    const hooks = this.codingHooks;
    if (!hooks) return 0;
    let processed = 0;
    let event: WebhookEvent | null;
    while (!this.stopping && (event = await this.claimCoding())) {
      // A shutdown that began during the claim: the event goes back before any work (WGW27).
      if (this.stopping || !(await hooks.take(event))) {
        await this.prisma.webhookEvent.update({
          where: { id: event.id },
          data: { status: 'WAITING_WORKSPACE', attempts: { decrement: 1 } },
        });
        break;
      }
      await this.handleCoding(event, hooks);
      processed++;
    }
    return processed;
  }

  private scheduleCoding(delayMs: number): void {
    if (this.stopping) return;
    this.codingTimer = setTimeout(() => {
      this.currentCodingTick = this.codingTick();
    }, delayMs);
  }

  private async codingTick(): Promise<void> {
    try {
      await (this.recovery ??= this.recover());
      await this.drainCodingOnce();
    } catch (error) {
      this.logger.error(
        `coding tick failed, retrying next tick: ${messageOf(error)}`,
      );
    } finally {
      this.scheduleCoding(POLL_INTERVAL_MS);
    }
  }

  /** The head of the coding queue → PROCESSING, only while it is still waiting and not parked; null when not due. */
  private async claimCoding(): Promise<WebhookEvent | null> {
    for (;;) {
      const head = await this.prisma.webhookEvent.findFirst({
        where: { status: 'WAITING_WORKSPACE', parkedAt: null },
        orderBy: { receivedAt: 'asc' },
        select: { id: true, availableAt: true },
      });
      // WP32: the oldest approval keeps its place, also during a short wait.
      if (!head || head.availableAt.getTime() > Date.now()) return null;
      const { count } = await this.prisma.webhookEvent.updateMany({
        where: { id: head.id, status: 'WAITING_WORKSPACE', parkedAt: null },
        data: { status: 'PROCESSING', attempts: { increment: 1 } },
      });
      if (count === 1) {
        return this.prisma.webhookEvent.findUniqueOrThrow({
          where: { id: head.id },
        });
      }
    }
  }

  /** One coding pass: the processor on an approval's turn, its result, then `finish()` whatever happened. */
  private async handleCoding(
    event: WebhookEvent,
    hooks: CodingJobHooks,
  ): Promise<void> {
    const label = `coding delivery=${event.deliveryId} event=${event.eventName} action=${event.action ?? '-'}`;
    let end: CodingPassEnd = { final: false };
    try {
      try {
        const result = await this.requireProcessor().process(event, {
          workspaceTurn: true,
        });
        end = await this.codingResult(event, result, label);
      } catch (error) {
        end = await this.codingFailure(event, error, label);
      }
    } finally {
      try {
        await hooks.finish(event, end);
      } catch (finishError) {
        this.logger.error(
          `${label} the coding job's end failed: ${messageOf(finishError)}`,
        );
      }
    }
  }

  /** WP12: a final status, or back to the coding queue with the attempt taken back. */
  private async codingResult(
    event: WebhookEvent,
    result: ProcessResult,
    label: string,
  ): Promise<CodingPassEnd> {
    switch (result.status) {
      case 'DONE':
      case 'IGNORED':
        await this.prisma.webhookEvent.update({
          where: { id: event.id },
          data: {
            status: result.status,
            ignoreReason: result.status === 'IGNORED' ? result.reason : null,
            processedAt: new Date(),
          },
        });
        this.logger.log(
          `${label} ${result.status}${result.status === 'IGNORED' ? ` (${result.reason})` : ''}`,
        );
        return { final: true, status: result.status };
      case 'WAIT':
        await this.backToQueue(event, result.delayMs);
        this.logger.debug(`${label} WAIT ${result.delayMs / 1000} s`);
        return { final: false };
      case 'WAITING_WORKSPACE':
        // A hand-off inside a turn is a bug: it fails like any error and is retried.
        if (!result.parked)
          throw new Error('a hand-off inside an approval’s turn');
        // Row 40: the router wrote `parked_at`; the put-back never touches it.
        await this.backToQueue(event, 0);
        this.logger.log(`${label} parked`);
        return { final: false };
    }
  }

  /**
   * WP12: an InterruptedError (a shutdown, a signal the bot didn't send) goes back now, the attempt taken back, never
   * FAILED; anything else takes the shared failure rule, back to the coding queue.
   */
  private async codingFailure(
    event: WebhookEvent,
    error: unknown,
    label: string,
  ): Promise<CodingPassEnd> {
    if (error instanceof InterruptedError) {
      await this.backToQueue(event, 0);
      this.logger.warn(
        `${label} interrupted, back in the queue: ${messageOf(error)}`,
      );
      return { final: false };
    }
    return (await this.fail(event, error, label, 'WAITING_WORKSPACE'))
      ? { final: true, status: 'FAILED' }
      : { final: false };
  }

  /** Back to the coding queue after `delayMs`, the attempt taken back; `parked_at` is never touched (WP3). */
  private async backToQueue(
    event: WebhookEvent,
    delayMs: number,
  ): Promise<void> {
    await this.prisma.webhookEvent.update({
      where: { id: event.id },
      data: {
        status: 'WAITING_WORKSPACE',
        attempts: { decrement: 1 },
        availableAt: new Date(Date.now() + delayMs),
      },
    });
  }

  /** Oldest due PENDING row → PROCESSING, with an update that only wins if it is still PENDING. */
  private async claimNext(): Promise<WebhookEvent | null> {
    for (;;) {
      const candidate = await this.prisma.webhookEvent.findFirst({
        where: { status: 'PENDING', availableAt: { lte: new Date() } },
        orderBy: { receivedAt: 'asc' },
        select: { id: true },
      });
      if (!candidate) return null;

      const { count } = await this.prisma.webhookEvent.updateMany({
        where: { id: candidate.id, status: 'PENDING' },
        data: { status: 'PROCESSING', attempts: { increment: 1 } },
      });
      if (count === 1) {
        return this.prisma.webhookEvent.findUniqueOrThrow({
          where: { id: candidate.id },
        });
      }
      // Another claimer won this row: look for the next one.
    }
  }

  private async handle(event: WebhookEvent): Promise<void> {
    const label = `delivery=${event.deliveryId} event=${event.eventName} action=${event.action ?? '-'}`;
    try {
      const result = await this.requireProcessor().process(event);
      if (result.status === 'WAIT') {
        await this.wait(event, result.delayMs, label);
        return;
      }
      if (result.status === 'WAITING_WORKSPACE') {
        await this.handOff(event, label);
        return;
      }
      await this.prisma.webhookEvent.update({
        where: { id: event.id },
        data: {
          status: result.status,
          ignoreReason: result.status === 'IGNORED' ? result.reason : null,
          processedAt: new Date(),
        },
      });
      this.logger.log(
        `${label} ${result.status}${result.status === 'IGNORED' ? ` (${result.reason})` : ''}`,
      );
    } catch (error) {
      await this.fail(event, error, label);
    }
  }

  /**
   * Spec 3 worker rule, extended by spec 4 (src/events/failure-rule.ts since spec 8): a permanent ProviderError or
   * LlmError and every StepConfigError fail at once; anything else retries, never sooner than the provider's
   * retryAfterSeconds (A2). Spec 8 (WP12): the coding worker's failures too, back to its own queue; true when the
   * row is FAILED.
   */
  private async fail(
    event: WebhookEvent,
    error: unknown,
    label: string,
    queue: 'PENDING' | 'WAITING_WORKSPACE' = 'PENDING',
  ): Promise<boolean> {
    const lastError = messageOf(error).slice(0, MAX_ERROR_LENGTH);
    const permanent = isPermanentFailure(error);
    if (isFinalFailure(error, event.attempts)) {
      const failed = await this.prisma.webhookEvent.update({
        where: { id: event.id },
        data: { status: 'FAILED', lastError, processedAt: new Date() },
      });
      this.logger.error(
        `${label} FAILED after ${event.attempts} attempt(s)${permanent ? ' (permanent error)' : ''}: ${lastError}`,
      );
      await this.notifyFailed(failed, error, label);
      return true;
    }
    const retryAfterMs = isProviderOrLlmError(error)
      ? (error.detail.retryAfterSeconds ?? 0) * 1000
      : 0;
    // Spec 8 (WP10): an InterruptedError is never final, so its attempts may pass the table's end.
    const backoff = BACKOFF_MS[Math.min(event.attempts, BACKOFF_MS.length - 1)];
    const delayMs = Math.max(backoff, retryAfterMs);
    await this.prisma.webhookEvent.update({
      where: { id: event.id },
      data: {
        status: queue,
        lastError,
        availableAt: new Date(Date.now() + delayMs),
      },
    });
    this.logger.warn(
      `${label} attempt ${event.attempts}/${MAX_ATTEMPTS} failed, retry in ${delayMs / 1000} s: ${lastError}`,
    );
    return false;
  }

  /**
   * Spec 5 (RLW11): back to PENDING after the delay, the attempt taken back (claimNext counted it). No
   * lastError: waiting is not a failure. The processor logs why it waits.
   */
  private async wait(
    event: WebhookEvent,
    delayMs: number,
    label: string,
  ): Promise<void> {
    await this.prisma.webhookEvent.update({
      where: { id: event.id },
      data: {
        status: 'PENDING',
        attempts: { decrement: 1 },
        availableAt: new Date(Date.now() + delayMs),
      },
    });
    this.logger.debug(`${label} WAIT ${delayMs / 1000} s`);
  }

  /**
   * Spec 8 (WGW1, plan WP9): the event goes to the coding worker. Its attempts start again (the coding pass gets its
   * own three), due now, not processed: it isn't finished, so its wait and its sign go on.
   */
  private async handOff(event: WebhookEvent, label: string): Promise<void> {
    await this.prisma.webhookEvent.update({
      where: { id: event.id },
      data: {
        status: 'WAITING_WORKSPACE',
        attempts: 0,
        availableAt: new Date(),
        lastError: null,
      },
    });
    this.logger.log(`${label} WAITING_WORKSPACE (handed to the coding worker)`);
  }

  /**
   * Spec 5 (RLW11): the processor's failure hook, once per FAILED row, awaited here so its writes (a stop)
   * are saved before the next event is claimed (RL7). Its own error only goes to the log.
   */
  private async notifyFailed(
    event: WebhookEvent,
    error: unknown,
    label: string,
  ): Promise<void> {
    try {
      await this.requireProcessor().failed(event, error);
    } catch (hookError) {
      this.logger.error(
        `${label} failure hook failed, the row stays FAILED: ${messageOf(hookError)}`,
      );
    }
  }
}

/** The two errors that carry a kind and a retry delay. */
function isProviderOrLlmError(
  error: unknown,
): error is ProviderError | LlmError {
  return error instanceof ProviderError || error instanceof LlmError;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
