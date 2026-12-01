import { Module, type OnModuleInit } from '@nestjs/common';
import { EventsModule } from '../events/events.module.js';
import { EventsWorker } from '../events/events.worker.js';
import { GitHubModule } from '../github/github.module.js';
import { SecretScanModule } from '../secret-scan/secret-scan.module.js';
import { StepHandlerRegistry } from '../workflow/step-handler.registry.js';
import { WorkflowModule } from '../workflow/workflow.module.js';
import { WorkspaceGitModule } from './workspace-git.module.js';
import { CodingPass, WorkspaceJobHooks } from './workspace-job.hooks.js';
import { WorkspaceJobsStore } from './workspace-jobs.store.js';
import { WorkspaceHandler } from './workspace.handler.js';

/**
 * Spec 8 (WGW24, plan WP21): the coding job. Registers the `workspace` handler with spec 5's registry and the coding
 * worker's hooks with the worker (as WorkflowModule registers the processor, spec 2 AW5); neither module imports
 * this one. `WorkspaceGitModule` holds what runs git and commands (the smoke uses it alone).
 */
@Module({
  imports: [
    WorkspaceGitModule,
    EventsModule,
    WorkflowModule,
    GitHubModule,
    SecretScanModule,
  ],
  providers: [
    WorkspaceJobsStore,
    CodingPass,
    WorkspaceHandler,
    WorkspaceJobHooks,
  ],
})
export class WorkspaceModule implements OnModuleInit {
  constructor(
    private readonly registry: StepHandlerRegistry,
    private readonly worker: EventsWorker,
    private readonly handler: WorkspaceHandler,
    private readonly hooks: WorkspaceJobHooks,
  ) {}

  onModuleInit(): void {
    this.registry.register('workspace', this.handler);
    this.worker.registerCodingHooks(this.hooks);
  }
}
