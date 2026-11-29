// `npm run workspace:smoke` (spec 8, WG7, dev-only): every git step of the bot once on TARGET_REPO. Config, Prisma
// (the workspace lease) and WorkspaceGitModule, whose startup checks run first (GitHubModule's too); no worker, no
// HTTP. Stop `npm run dev` first: this builds into dist/.
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { validateEnv, type Env } from '../../config/env.schema.js';
import {
  REPO_PROVIDER,
  type RepoProvider,
} from '../../contracts/repo-provider.js';
import { GitHubStartupError } from '../../github/github-startup.js';
import { PrismaModule } from '../../prisma/prisma.module.js';
import { commandEnv } from '../command-env.js';
import { GitError, GitRunner } from '../git-runner.js';
import { WorkspaceGitModule } from '../workspace-git.module.js';
import { WorkspaceLeaseService } from '../workspace-lease.service.js';
import { WorkspaceStartupError } from '../workspace-startup.js';
import { WorkspaceService } from '../workspace.service.js';
import { WorktreesService } from '../worktrees.service.js';
import {
  isSmokeBranch,
  runWorkspaceSmoke,
  type CloneSnapshot,
} from './run-workspace-smoke.js';

const USAGE = 'Usage: npm run workspace:smoke [-- --branch smoke/<name>]';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    PrismaModule,
    WorkspaceGitModule,
  ],
})
class SmokeModule {}

const print = (line: string) => process.stdout.write(`${line}\n`);

/** The `--branch` option; null when the arguments are wrong. */
function cliBranch(): string | undefined | null {
  try {
    const { values } = parseArgs({ options: { branch: { type: 'string' } } });
    return values.branch;
  } catch {
    return null;
  }
}

const branch = cliBranch();
if (branch === null) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(1);
}
// WGW22: refused before any git runs (the context's startup checks run git).
if (branch !== undefined && !isSmokeBranch(branch)) {
  print(
    `FAIL branch: ${branch} isn't a smoke/ branch; the smoke never pushes another (WGW22)`,
  );
  process.exit(1);
}

let context;
try {
  context = await NestFactory.createApplicationContext(SmokeModule, {
    abortOnError: false,
    logger: ['error', 'warn'], // the output is the check lines
  });
} catch (error) {
  if (
    !(error instanceof GitHubStartupError) &&
    !(error instanceof WorkspaceStartupError)
  )
    throw error;
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
}

const config = context.get<ConfigService<Env, true>>(ConfigService);
const clone = config.get('WORKSPACE_REPO_PATH', { infer: true });
const git = context.get(GitRunner);

/**
 * WP26: a plain read of the developer's clone or settings, outside the bot's runner (which hides the global
 * settings by design): their own account's environment (WGW8, no bot variable) and no optional lock, so
 * `git status` never writes their index.
 */
function developerGit(
  args: string[],
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { env: { ...commandEnv(), GIT_OPTIONAL_LOCKS: '0' }, encoding: 'utf8' },
      (error, stdout) =>
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout,
        }),
    );
  });
}

async function hooksDigest(): Promise<string> {
  const hooks = join(clone, '.git', 'hooks');
  if (!existsSync(hooks)) return '';
  const entries = await readdir(hooks, { withFileTypes: true });
  const lines = await Promise.all(
    entries
      .filter((entry) => entry.isFile())
      .map(async ({ name }) => {
        const hash = createHash('sha256')
          .update(await readFile(join(hooks, name)))
          .digest('hex');
        return `${name} ${hash}`;
      }),
  );
  return lines.sort().join('\n');
}

const ok = await runWorkspaceSmoke(
  {
    git,
    worktrees: context.get(WorktreesService),
    workspace: context.get(WorkspaceService),
    lease: context.get(WorkspaceLeaseService),
    repos: context.get<RepoProvider>(REPO_PROVIDER),
    cloneSnapshot: async (): Promise<CloneSnapshot> => ({
      status: (await developerGit(['-C', clone, 'status', '--porcelain']))
        .stdout,
      branch: (await developerGit(['-C', clone, 'branch', '--show-current']))
        .stdout,
      origin: (
        await developerGit(['-C', clone, 'for-each-ref', 'refs/remotes/origin'])
      ).stdout,
      config: await readFile(join(clone, '.git', 'config'), 'utf8'),
      hooks: await hooksDigest(),
    }),
    globalUserName: async () => {
      const result = await developerGit([
        'config',
        '--global',
        '--get',
        'user.name',
      ]);
      return result.code === 0 ? result.stdout.trim() : null;
    },
    extraHeaders: async (folder) => {
      const names: string[] = [];
      try {
        const { stdout } = await git.run('clone', [
          'config',
          '--null',
          '--name-only',
          '--get-regexp',
          'extraheader',
        ]);
        names.push(...stdout.split('\0').filter(Boolean));
      } catch (error) {
        if (!(error instanceof GitError && error.exitCode === 1)) throw error;
      }
      // The worktree's own settings, when the clone has them (`extensions.worktreeConfig`).
      const own = join(
        clone,
        '.git',
        'worktrees',
        basename(folder),
        'config.worktree',
      );
      if (existsSync(own) && /extraheader/i.test(await readFile(own, 'utf8')))
        names.push(`${basename(folder)}'s config.worktree`);
      return names;
    },
    writeFile: async (path, content) => {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    },
  },
  {
    branch,
    base: config.get('TARGET_BASE_BRANCH', { infer: true }),
    repo: config.get('TARGET_REPO', { infer: true }),
    clone,
    now: new Date(),
    holderId: randomUUID(),
  },
  print,
);
print(ok ? 'Smoke: every check passed.' : 'Smoke: FAILED.');
await context.close();
process.exit(ok ? 0 : 1);
