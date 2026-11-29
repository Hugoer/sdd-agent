// Spec 3 and 4's failure rule, moved from the worker unchanged (spec 8, WGW25): the router uses it too, so it
// writes a final failure's stop while the job still holds the issue's lease.
import { InterruptedError } from '../contracts/interrupted-error.js';
import { LlmError, StepConfigError } from '../contracts/llm-error.js';
import { ProviderError } from '../contracts/provider-error.js';

export const MAX_ATTEMPTS = 3;
/** Delay before the next try, indexed by attempts already made (1st failure → 5 s, 2nd → 30 s). */
export const BACKOFF_MS = [0, 5_000, 30_000];

/** A permanent ProviderError or LlmError and every StepConfigError fail at once. */
export function isPermanentFailure(error: unknown): boolean {
  return (
    error instanceof StepConfigError ||
    ((error instanceof ProviderError || error instanceof LlmError) &&
      error.kind === 'permanent')
  );
}

/**
 * The event fails for good: a permanent error, or the last of MAX_ATTEMPTS. Spec 8 (plan WP10): an InterruptedError
 * (a shutdown, a signal the bot didn't send) never does, so a shutdown on a third attempt stops nothing.
 */
export function isFinalFailure(error: unknown, attempts: number): boolean {
  if (error instanceof InterruptedError) return false;
  return isPermanentFailure(error) || attempts >= MAX_ATTEMPTS;
}
