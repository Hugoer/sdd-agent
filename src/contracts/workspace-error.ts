// Spec 8 (WGW26, plan WP16): the workspace step's permanent errors. Here so `stopCauseOf()` in src/workflow can map
// them without importing src/workspace.
import { StepConfigError } from './llm-error.js';

export type WorkspaceErrorCode =
  | 'workspace-fetch' // GitHub refused the bot's fetch of the base branch
  | 'workspace-folder' // a folder of the run's name isn't one of the clone's worktrees
  | 'workspace-push' // a push refused by the push function's guards (spec 9 makes it a stop)
  | 'workspace-env-file'; // a commit that holds the env file (WG6; spec 9 makes it a stop)

/** A StepConfigError, so the worker fails the event at once (permanent). The message is safe to post. */
export class WorkspaceError extends StepConfigError {
  constructor(
    readonly code: WorkspaceErrorCode,
    message: string,
  ) {
    super(message);
  }
}
