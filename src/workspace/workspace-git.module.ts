import { Module } from '@nestjs/common';
import { GitHubModule } from '../github/github.module.js';
import { SecretScanModule } from '../secret-scan/secret-scan.module.js';
import { GitRunner } from './git-runner.js';
import { SetupCommandRunner } from './setup-command.js';
import { WorkspaceLeaseService } from './workspace-lease.service.js';
import { WorkspaceStartup } from './workspace-startup.js';
import { WorkspaceService } from './workspace.service.js';
import { WorktreesService } from './worktrees.service.js';

/**
 * Spec 8 (WGW24, plan WP21): the bot's git and the run's worktree. Everything that runs git or a command; no
 * worker, no handler, so `npm run workspace:smoke` builds a context with this module alone. `GitHubModule` gives
 * the push credentials (spec 3, G8), `SecretScanModule` the push's scan (WGW7).
 */
@Module({
  imports: [GitHubModule, SecretScanModule],
  providers: [
    GitRunner,
    WorktreesService,
    SetupCommandRunner,
    WorkspaceService,
    // WGW3: the one coding-job lease (PrismaModule is global).
    WorkspaceLeaseService,
    // WGW15: every start checks the clone, the two folders and the env file first.
    WorkspaceStartup,
  ],
  exports: [
    GitRunner,
    WorktreesService,
    SetupCommandRunner,
    WorkspaceService,
    WorkspaceLeaseService,
  ],
})
export class WorkspaceGitModule {}
