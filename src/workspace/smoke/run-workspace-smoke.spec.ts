import { ConfigService } from '@nestjs/config';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import type { Env } from '../../config/env.schema.js';
import { SecretScanner } from '../../secret-scan/secret-scanner.js';
import type { GitPlace, GitResult, GitRunner } from '../git-runner.js';
import { SetupCommandRunner } from '../setup-command.js';
import type { LeaseHolder } from '../workspace-lease.service.js';
import { WorkspaceService } from '../workspace.service.js';
import { WorktreesService } from '../worktrees.service.js';
import {
  isSmokeBranch,
  runWorkspaceSmoke,
  utcStamp,
  type CloneSnapshot,
  type SmokeDeps,
} from './run-workspace-smoke.js';

const SHA = '1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b';
const NOW = new Date('2026-11-29T10:10:10Z');
const SNAPSHOT: CloneSnapshot = {
  status: ' M README.md\n',
  branch: 'wip\n',
  origin: `${SHA} commit refs/remotes/origin/main\n`,
  config: '[core]\n',
  hooks: 'pre-commit.sample abc',
};

/** A runner that records every call and answers the few the smoke's services ask. */
class RecordingRunner {
  readonly calls: { place: GitPlace; args: readonly string[] }[] = [];
  readonly ignoreFile = '/tmp/.sdd-agent-ignore';
  fetched = 0;

  fetchBase(): Promise<string> {
    this.fetched++;
    return Promise.resolve(SHA);
  }

  run(place: GitPlace, args: readonly string[]): Promise<GitResult> {
    this.calls.push({ place, args });
    const out = (stdout: string) => Promise.resolve({ stdout, stderr: '' });
    if (args[0] === 'branch') return out('\n');
    if (args[0] === 'rev-parse') return out(`${SHA}\n`);
    if (args[0] === 'diff' && args.includes('--cached'))
      return out('.sdd-agent-smoke/20261129-101010.md\0');
    if (args[0] === 'diff')
      return out(
        'diff --git a/x b/x\n@@ -0,0 +1 @@\n+sdd-agent workspace smoke\n',
      );
    return out('');
  }
}

function deps(overrides: Partial<SmokeDeps> = {}) {
  const config = new ConfigService<Env, true>({
    GITHUB_WEBHOOK_SECRET: 'unit-webhook-secret',
    GOOGLE_API_KEY: 'unit-google-api-key',
    TARGET_BASE_BRANCH: 'main',
    WORKSPACE_WORKTREES_PATH: tmpdir(),
    WORKSPACE_SETUP_COMMAND: '',
    WORKSPACE_ENV_FILE: '',
    WORKSPACE_ENV_FILE_NAME: '.env',
  });
  const git = new RecordingRunner();
  const runner = git as unknown as GitRunner;
  const repos = {
    getPushCredentials: () =>
      Promise.resolve({
        authorName: 'test-app[bot]',
        authorEmail: '1+test-app[bot]@users.noreply.github.com',
        remoteUrl: 'https://github.com/test-owner/test-repo.git',
        token: 'fake-push-token',
        expiresAt: new Date(),
      }),
  };
  const worktrees = new WorktreesService(runner, config);
  const holders: LeaseHolder[] = [];
  let released = 0;
  const all: SmokeDeps = {
    git: runner,
    worktrees,
    workspace: new WorkspaceService(
      config,
      runner,
      worktrees,
      new SetupCommandRunner(),
      repos as never,
      new SecretScanner(config),
    ),
    lease: {
      hold: (holder) => {
        holders.push(holder);
        return Promise.resolve({
          holder,
          release: () => {
            released++;
            return Promise.resolve();
          },
        });
      },
    },
    repos,
    cloneSnapshot: () => Promise.resolve({ ...SNAPSHOT }),
    globalUserName: () => Promise.resolve('Hugo'),
    extraHeaders: () => Promise.resolve([]),
    writeFile: () => Promise.resolve(),
    ...overrides,
  };
  return { all, git, holders, released: () => released };
}

const OPTIONS = {
  base: 'main',
  repo: 'test-owner/test-repo',
  clone: '/Users/you/Projects/sdd-agent-sandbox',
  now: NOW,
  holderId: '00000000-0000-4000-8000-00000000abcd',
};

async function smoke(all: SmokeDeps, branch?: string) {
  const lines: string[] = [];
  const ok = await runWorkspaceSmoke(all, { ...OPTIONS, branch }, (line) =>
    lines.push(line),
  );
  return { ok, lines };
}

describe('the smoke’s names (WGW22, WP26)', () => {
  it('stamps in UTC: yyyymmdd-hhmmss', () => {
    expect(utcStamp(NOW)).toBe('20261129-101010');
  });

  it.each([
    ['smoke/workspace-20261129-101010', true],
    ['smoke/x', true],
    ['main', false],
    ['feature/x', false],
    ['smoke/', false],
    ['smoke/a..b', true], // the push function's check-ref-format refuses it
    ['agent/42-run-2', false],
  ])('%s is a smoke branch: %s', (branch, expected) => {
    expect(isSmokeBranch(branch)).toBe(expected);
  });
});

describe('runWorkspaceSmoke', () => {
  it('passes every step, in order, and prints the commit and the delete commands', async () => {
    const { all, holders, released } = deps();
    const { ok, lines } = await smoke(all);

    expect(ok).toBe(true);
    expect(lines).toEqual([
      'PASS branch: smoke/workspace-20261129-101010',
      'PASS workspace lease: taken',
      'PASS fetch: main at 1a2b3c4, into the hidden ref',
      'PASS worktree: smoke-20261129-101010 at 1a2b3c4',
      'PASS commit: 1a2b3c4 on smoke/workspace-20261129-101010, as test-app[bot]',
      'PASS push: smoke/workspace-20261129-101010 at 1a2b3c4, with its own fresh token',
      'PASS no extraheader: in the clone and the worktree',
      'PASS your clone unchanged: status, branch, origin/*, .git/config, hooks',
      'PASS global user.name unchanged: Hugo',
      'PASS worktree removed: smoke-20261129-101010 (the branch stays in your clone)',
      'PASS workspace lease: released',
      `Commit: https://github.com/test-owner/test-repo/commit/${SHA}`,
      'To delete the smoke branch (the bot never deletes branches), in your clone:',
      '  git -C /Users/you/Projects/sdd-agent-sandbox branch -D smoke/workspace-20261129-101010',
      '  git -C /Users/you/Projects/sdd-agent-sandbox push origin --delete smoke/workspace-20261129-101010',
    ]);
    expect(holders).toEqual([{ eventId: OPTIONS.holderId, taskId: null }]);
    expect(released()).toBe(1);
  });

  it.each(['main', 'feature/x'])(
    '--branch %s is refused with no git call and no lease',
    async (branch) => {
      const { all, git, holders } = deps();
      const { ok, lines } = await smoke(all, branch);
      expect(ok).toBe(false);
      expect(lines).toEqual([
        `FAIL branch: ${branch} isn't a smoke/ branch; the smoke never pushes another (WGW22)`,
      ]);
      expect(git.calls).toEqual([]);
      expect(git.fetched).toBe(0);
      expect(holders).toEqual([]);
    },
  );

  it('a live coding job holding the workspace → refused, no git call', async () => {
    const { all, git } = deps({ lease: { hold: () => Promise.resolve(null) } });
    const { ok, lines } = await smoke(all);
    expect(ok).toBe(false);
    expect(lines.at(-1)).toBe(
      'FAIL workspace lease: a coding job holds the workspace; stop the app first, or wait until its job ends',
    );
    expect(git.calls).toEqual([]);
    expect(git.fetched).toBe(0);
  });

  it('never runs git branch -D, push --delete or --force: every runner call', async () => {
    const { all, git } = deps();
    await smoke(all);
    expect(git.calls.length).toBeGreaterThan(0);
    for (const { args } of git.calls) {
      const line = args.join(' ');
      expect(line).not.toMatch(
        /\bbranch -[dD]\b|--delete|--force|(^| )-f( |$)/,
      );
      if (args[0] === 'push')
        expect(args.slice(1)).not.toContainEqual(
          expect.stringMatching(/^\+|^:/),
        );
    }
  });

  it('a failed push still removes the worktree and releases the lease', async () => {
    const { all, released } = deps();
    const failing = {
      ...all,
      workspace: {
        commit: all.workspace.commit.bind(all.workspace),
        push: () => Promise.reject(new Error("GitHub refused the bot's push")),
      },
    };
    const { ok, lines } = await smoke(failing);
    expect(ok).toBe(false);
    expect(lines).toContain("FAIL push: GitHub refused the bot's push");
    expect(lines).toContain(
      'PASS worktree removed: smoke-20261129-101010 (the branch stays in your clone)',
    );
    expect(lines.at(-1)).toBe('PASS workspace lease: released');
    expect(released()).toBe(1);
  });

  it('a changed clone, an extraheader or another user.name fail their checks', async () => {
    let calls = 0;
    let names = 0;
    const { all } = deps({
      cloneSnapshot: () =>
        Promise.resolve(
          calls++ === 0 ? { ...SNAPSHOT } : { ...SNAPSHOT, branch: 'main\n' },
        ),
      extraHeaders: () =>
        Promise.resolve(['http.https://github.com/.extraheader']),
      globalUserName: () =>
        Promise.resolve(names++ === 0 ? 'Hugo' : 'test-app[bot]'),
    });
    const { ok, lines } = await smoke(all);
    expect(ok).toBe(false);
    expect(lines).toContain(
      'FAIL no extraheader: found http.https://github.com/.extraheader',
    );
    expect(lines).toContain('FAIL your clone unchanged: changed: branch');
    expect(lines).toContain('FAIL global user.name unchanged: Hugo');
  });
});
