import { describe, expect, it } from 'vitest';
import { StepConfigError } from './llm-error.js';
import { WorkspaceError } from './workspace-error.js';

describe('WorkspaceError (WGW26, plan WP16)', () => {
  it('is a StepConfigError, so the worker fails the event at once, and carries its code', () => {
    const error = new WorkspaceError(
      'workspace-fetch',
      "GitHub refused the bot's fetch of `main`",
    );
    expect(error).toBeInstanceOf(StepConfigError);
    expect(error.code).toBe('workspace-fetch');
    expect(error.message).toBe("GitHub refused the bot's fetch of `main`");
  });
});
