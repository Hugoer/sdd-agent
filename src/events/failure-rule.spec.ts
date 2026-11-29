import { describe, expect, it } from 'vitest';
import { InterruptedError } from '../contracts/interrupted-error.js';
import { LlmError, StepConfigError } from '../contracts/llm-error.js';
import { ProviderError } from '../contracts/provider-error.js';
import { WorkspaceError } from '../contracts/workspace-error.js';
import {
  BACKOFF_MS,
  isFinalFailure,
  isPermanentFailure,
  MAX_ATTEMPTS,
} from './failure-rule.js';

describe('the failure rule (spec 3 and 4; shared since spec 8, WGW25)', () => {
  it('keeps spec 3’s numbers: 3 attempts, 5 s then 30 s', () => {
    expect(MAX_ATTEMPTS).toBe(3);
    expect(BACKOFF_MS).toEqual([0, 5_000, 30_000]);
  });

  it.each([
    ['a StepConfigError', new StepConfigError('missing skills: plan')],
    [
      'a WorkspaceError (a StepConfigError)',
      new WorkspaceError('workspace-folder', 'x'),
    ],
    ['a permanent ProviderError', new ProviderError('404', 'permanent')],
    [
      'a permanent LlmError',
      new LlmError('no model', 'permanent', 'unknown-model'),
    ],
  ])('%s fails at once', (_name, error) => {
    expect(isPermanentFailure(error)).toBe(true);
    expect(isFinalFailure(error, 1)).toBe(true);
  });

  it.each([
    ['a transient ProviderError', new ProviderError('503', 'transient')],
    ['a transient LlmError', new LlmError('busy', 'transient', 'rate-limited')],
    ['any other error', new Error('boom')],
  ])('%s is final only on the last attempt', (_name, error) => {
    expect(isPermanentFailure(error)).toBe(false);
    expect(isFinalFailure(error, 1)).toBe(false);
    expect(isFinalFailure(error, 2)).toBe(false);
    expect(isFinalFailure(error, 3)).toBe(true);
  });

  it('an InterruptedError is never final, not even on the third attempt (plan WP10)', () => {
    const error = new InterruptedError('the app is shutting down');
    expect(isFinalFailure(error, 1)).toBe(false);
    expect(isFinalFailure(error, 3)).toBe(false);
    expect(isFinalFailure(error, 9)).toBe(false);
  });
});
