import type { WebhookEvent } from '../generated/prisma/client.js';

export type ProcessResult =
  | { status: 'DONE' }
  | { status: 'IGNORED'; reason: string }
  /** Spec 5 (RLW11): back to PENDING after `delayMs`; this attempt doesn't count. */
  | { status: 'WAIT'; delayMs: number }
  /**
   * Spec 8 (WGW1, plan WP9): handed to the coding worker (row 21), or, `parked`, back to its queue while the run is
   * stopped (row 40; the router wrote `parked_at`). The event isn't finished: no `processed_at`, no sign change.
   */
  | { status: 'WAITING_WORKSPACE'; parked?: true };

/** Spec 8 (plan WP9): the coding worker's pass is an approval's turn (WGW3); the normal worker passes none. */
export interface ProcessPass {
  workspaceTurn: boolean;
}

/**
 * Decides what a stored event means (spec 2, AW5). The module that owns processing registers exactly one
 * with `EventsWorker.registerProcessor()` (spec 2: intake's placeholder; spec 5 replaces it). A thrown error
 * goes to the worker's failure rule (a permanent ProviderError or LlmError and every StepConfigError fail at
 * once, anything else is retried; spec 4 added the two LLM errors).
 */
export interface EventProcessor {
  process(event: WebhookEvent, pass?: ProcessPass): Promise<ProcessResult>;
  /**
   * Spec 5 (RLW11): called once, after the worker marked the event FAILED (a permanent error or the last
   * attempt), with the row as saved and the error. Awaited before the next event is claimed; an error it
   * throws is logged and the row stays FAILED.
   */
  failed(event: WebhookEvent, error: unknown): Promise<void>;
  /**
   * Spec 13 (BFW10, plan FP13, FP23): optional, called once after the crash reset, at the start of the worker's
   * first tick, before its first claim (the webhook port is already open). An error it throws is one log line and
   * the worker starts anyway.
   */
  recover?(): Promise<void>;
}
