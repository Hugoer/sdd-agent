import { describe, expect, it } from 'vitest';
import { jobEnding, type JobEndingInput } from './workspace-job.hooks.js';

// Spec 8 (WGW17, plan WP13): how a coding job's row ends, from what its last pass left.
describe('jobEnding (WP13)', () => {
  const input = (over: Partial<JobEndingInput>): JobEndingInput => ({
    record: null,
    status: 'DONE',
    ignoreReason: null,
    stopCause: null,
    ...over,
  });

  it('the handler’s record wins: ready, even when the run then stopped at `code`', () => {
    expect(
      jobEnding(
        input({
          record: { outcome: 'ready' },
          status: 'FAILED',
          stopCause: 'step-not-built',
        }),
      ),
    ).toEqual({ outcome: 'ready', cause: null });
  });

  it('dirty and failed records keep their cause', () => {
    expect(
      jobEnding(
        input({ record: { outcome: 'dirty', cause: 'workspace-dirty' } }),
      ),
    ).toEqual({ outcome: 'dirty', cause: 'workspace-dirty' });
    expect(
      jobEnding(
        input({ record: { outcome: 'failed', cause: 'workspace-setup' } }),
      ),
    ).toEqual({ outcome: 'failed', cause: 'workspace-setup' });
  });

  it('no record, the run stopped on this event: closed for issue-closed, else failed with its cause', () => {
    expect(jobEnding(input({ stopCause: 'issue-closed' }))).toEqual({
      outcome: 'closed',
      cause: 'issue-closed',
    });
    expect(
      jobEnding(input({ status: 'FAILED', stopCause: 'workspace-fetch' })),
    ).toEqual({ outcome: 'failed', cause: 'workspace-fetch' });
  });

  it('no record, IGNORED: run-ended → dropped; any other reason → ignored', () => {
    expect(
      jobEnding(input({ status: 'IGNORED', ignoreReason: 'run-ended' })),
    ).toEqual({ outcome: 'dropped', cause: null });
    expect(
      jobEnding(input({ status: 'IGNORED', ignoreReason: 'stale' })),
    ).toEqual({ outcome: 'ignored', cause: null });
  });

  it('no record, FAILED with no stop on this event → failed, internal-error', () => {
    expect(jobEnding(input({ status: 'FAILED' }))).toEqual({
      outcome: 'failed',
      cause: 'internal-error',
    });
  });

  it('no record, DONE with no stop (the turn never reached the workspace step) → ignored', () => {
    expect(jobEnding(input({}))).toEqual({ outcome: 'ignored', cause: null });
  });
});
