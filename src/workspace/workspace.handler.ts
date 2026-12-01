// Spec 8 (WG1, WG8, WGW1, WGW3, WGW17, plan WP13): the `workspace` handler of spec 5's registry. In the normal worker
// (no `workspaceTurn`) it hands the approval off to the coding queue; in the coding worker's pass, which holds the
// workspace lease, it shows the working sign and prepares the run's worktree; T14: the preparation's two stops
// (`WS_DIRTY`, `WS_SETUP_FAILED`) and the setup command's result on the job row.
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { SecretScanner } from '../secret-scan/secret-scanner.js';
import type { StepOutcome } from '../workflow/decide.js';
import type {
  StepContext,
  StepHandler,
} from '../workflow/step-handler.registry.js';
import { issueTag } from '../workflow/task.service.js';
import { folderName } from './branch-name.js';
import {
  dirtyBody,
  setupChangedBody,
  setupFailedBody,
  type LocalPaths,
} from './workspace-comments.js';
import { CodingPass } from './workspace-job.hooks.js';
import { WorkspaceJobsStore, type NewJob } from './workspace-jobs.store.js';
import {
  formatDuration,
  WorkspaceService,
  type PrepareResult,
} from './workspace.service.js';

/** `owner/repo#42` → 42. */
function issueNumberOf(externalRef: string): number {
  return Number(issueTag(externalRef).slice(1));
}

/** A folder as configured and as the system resolves it (macOS: `/var` → `/private/var`), for WGW20. */
function forms(path: string): string[] {
  try {
    return [...new Set([path, realpathSync(path)])];
  } catch {
    return [path];
  }
}

@Injectable()
export class WorkspaceHandler implements StepHandler {
  private readonly logger = new Logger(WorkspaceHandler.name);
  private readonly paths: LocalPaths;

  constructor(
    private readonly jobs: WorkspaceJobsStore,
    private readonly workspace: WorkspaceService,
    private readonly pass: CodingPass,
    private readonly scanner: SecretScanner,
    config: ConfigService<Env, true>,
  ) {
    this.paths = {
      worktrees: forms(config.get('WORKSPACE_WORKTREES_PATH', { infer: true })),
      home: forms(homedir()),
    };
  }

  run(context: StepContext): Promise<StepOutcome> {
    if (context.op !== 'claim')
      throw new Error(`workspace: no ${context.op} op`);
    return context.workspaceTurn
      ? this.prepare(context)
      : this.handOff(context);
  }

  /**
   * WGW1, WP13: the event's open row when it never took the workspace (a hand-off retried, a crash before the take),
   * else a new row (a `/retry` while the coding worker still ends this approval's pass). The queued comment: T16.
   */
  private async handOff(context: StepContext): Promise<StepOutcome> {
    const open = await this.jobs.openRow(context.lease.eventId);
    if (!open || open.startedAt !== null)
      await this.jobs.create(context.lease, this.newJob(context));
    return { type: 'WS_QUEUED' };
  }

  /** WG8, WGW3: the turn: the sign before the first git command, the row's start, the run's worktree. */
  private async prepare(context: StepContext): Promise<StepOutcome> {
    const { eventId } = context.lease;
    await context.working();
    let jobId = this.pass.jobOf(eventId);
    if (jobId === null) {
      jobId = (await this.jobs.create(context.lease, this.newJob(context))).id;
      this.pass.setJob(eventId, jobId);
    }
    const issue = issueNumberOf(context.task.ref.externalRef);
    const label = `#${issue} run ${context.run.number}`;
    const started = await this.jobs.start(context.lease, jobId);
    this.logger.log(
      !started.first
        ? `${label}: took the workspace again`
        : started.waitedMs === null
          ? `${label}: took the workspace right away`
          : `${label}: took the workspace after ${formatDuration(started.waitedMs)}`,
    );

    const result = await this.workspace.prepare({
      issue,
      run: context.run.number,
    });
    if (result.outcome === 'dirty') {
      // WG3: nothing was touched; the folder stays for the person.
      this.pass.record(eventId, { outcome: 'dirty', cause: 'workspace-dirty' });
      return {
        type: 'WS_DIRTY',
        body: dirtyBody({
          run: context.run.number,
          folder: result.name,
          changes: result.changes,
        }),
      };
    }
    // WGW9: the output blanked by the runner, then scanned; full paths in the row and the log, never in a comment.
    const tail = result.setup
      ? this.scanner.redact(result.setup.tail).text
      : null;
    await this.jobs.prepared(context.lease, jobId, {
      baseBranch: result.baseBranch,
      baseCommit: result.baseCommit,
      ...result.timings,
      envFile: result.envFile,
      setupCommand: result.setup?.command ?? null,
      setupExitCode: result.setup?.exitCode ?? null,
      setupOutput: tail,
    });
    return this.setupOutcome(context, label, result, tail ?? '');
  }

  /** WGW9: `ready` → `WS_CLAIMED`; a failed or changing setup command → `WS_SETUP_FAILED` with its body. */
  private setupOutcome(
    context: StepContext,
    label: string,
    result: Exclude<PrepareResult, { outcome: 'dirty' }>,
    tail: string,
  ): StepOutcome {
    const { eventId } = context.lease;
    const run = context.run.number;
    if (result.outcome === 'ready') {
      this.pass.record(eventId, { outcome: 'ready' });
      return { type: 'WS_CLAIMED' };
    }
    if (result.outcome === 'setup-changed') {
      const files = [...result.changes.changed, ...result.changes.added];
      this.logger.warn(
        `${label}: the setup command changed files in ${result.name}: ${files.join(', ')}`,
      );
      this.pass.record(eventId, {
        outcome: 'failed',
        cause: 'workspace-setup-changed',
      });
      return {
        type: 'WS_SETUP_FAILED',
        cause: 'workspace-setup-changed',
        body: setupChangedBody({
          run,
          folder: result.name,
          command: result.setup?.command ?? null,
          changes: result.changes,
        }),
      };
    }
    const { setup } = result;
    this.logger.warn(
      `${label}: the setup command ${setup.timedOut ? 'ran out of time' : `failed (exit code ${setup.exitCode})`} ` +
        `in ${result.name}; its last lines:\n${tail === '' ? '(no output)' : tail}`,
    );
    this.pass.record(eventId, { outcome: 'failed', cause: 'workspace-setup' });
    return {
      type: 'WS_SETUP_FAILED',
      cause: 'workspace-setup',
      body: setupFailedBody({
        run,
        folder: result.name,
        command: setup.command,
        exitCode: setup.exitCode,
        timedOut: setup.timedOut,
        tail,
        paths: this.paths,
      }),
    };
  }

  private newJob(context: StepContext): NewJob {
    return {
      taskId: context.task.id,
      runId: context.run.id,
      eventId: context.lease.eventId,
      folder: folderName(
        issueNumberOf(context.task.ref.externalRef),
        context.run.number,
      ),
    };
  }
}
