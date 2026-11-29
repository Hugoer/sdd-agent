// Spec 8 (WGW3, WGW19, WGW24, plan WP10): what WorkspaceModule plugs into the coding worker's loop, so src/events
// imports no feature module (as the processor, spec 2 AW5).
import type { WebhookEvent } from '../generated/prisma/client.js';

/** How a coding pass ended, for its job's end (plan WP12, WP13). */
export type CodingPassEnd =
  /** The event's final status: the job ends. */
  | { final: true; status: 'DONE' | 'IGNORED' | 'FAILED' }
  /** Back in the queue (a wait, a park, a retry, an interruption): only the workspace lease is released. */
  | { final: false };

export interface CodingJobHooks {
  /**
   * Claims the workspace lease for the event, which the loop already made `PROCESSING` (claim, then take: WP11).
   * False when a live job holds it: the event goes back unchanged.
   */
  take(event: WebhookEvent): Promise<boolean>;
  /** After every pass of a taken event, in `finally`: the job's end when final, then the lease released (WGW19). */
  finish(event: WebhookEvent, end: CodingPassEnd): Promise<void>;
  /** On shutdown (WGW27): stops the running command; the pass then ends with an InterruptedError. */
  abort(): void;
  /** For the startup reset (WP1): the workspace lease's holder event id, or null when free. */
  interrupted(): Promise<string | null>;
}
