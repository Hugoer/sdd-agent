import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WorkspaceError } from '../src/contracts/workspace-error.js';
import { writeIgnoreFile } from '../src/workspace/env-file.js';
import { BOT_IGNORE_FILE } from '../src/workspace/git-runner.js';
import { fixtureGit, resetGitFixture } from './git-fixture.js';
import { TEST_CLONE, TEST_GIT_REMOTE, TEST_WORKTREES } from './test-env.js';
import { buildWorkspace } from './workspace-helpers.js';

// Spec 8, plan T6: commit and push as the bot, on the git fixture's bare remote (spec 9 calls them; the smoke
// proves them on GitHub).
const job = { issue: 42, run: 2 };
const branch = 'agent/42-run-2-split-a-bill-evenly';
const BOT = 'test-app[bot] <1+test-app[bot]@users.noreply.github.com>';
const envDir = realpathSync(mkdtempSync(join(tmpdir(), 'sdd-agent-env-')));
const envFile = join(envDir, 'sandbox.env');

beforeAll(async () => {
  writeFileSync(envFile, 'SANDBOX_TEST_SECRET=spec8-check-0001\n');
  await writeIgnoreFile(join(TEST_WORKTREES, BOT_IGNORE_FILE), '.env');
});
beforeEach(() => resetGitFixture());
afterAll(() => {
  resetGitFixture();
  rmSync(envDir, { recursive: true, force: true });
});

/** A prepared worktree for run 2 of #42. */
async function ready(env: Parameters<typeof buildWorkspace>[0] = {}) {
  const built = buildWorkspace(env);
  const result = await built.service.prepare(job);
  if (result.outcome !== 'ready')
    throw new Error(`not ready: ${result.outcome}`);
  return { ...built, folder: result.folder, baseCommit: result.baseCommit };
}

const credentialCalls = (repo: { calls: { method: string }[] }) =>
  repo.calls.filter(({ method }) => method === 'getPushCredentials').length;

describe('commit as the bot (WG9, WGW5)', () => {
  it('commits as the bot, unsigned; the first commit creates the run’s branch', async () => {
    const { service, folder, baseCommit } = await ready();
    expect(fixtureGit(['branch', '--list', branch], TEST_CLONE)).toBe('');
    writeFileSync(join(folder, 'split.ts'), 'export const split = 1;\n');

    const sha = await service.commit(folder, {
      branch,
      message: 'Split a bill evenly',
    });

    expect(
      fixtureGit(
        ['log', '-1', '--format=%an <%ae>|%cn <%ce>|%G?|%s|%P', sha],
        folder,
      ),
    ).toBe(`${BOT}|${BOT}|N|Split a bill evenly|${baseCommit}`);
    expect(fixtureGit(['branch', '--show-current'], folder)).toBe(branch);
    expect(fixtureGit(['rev-parse', `refs/heads/${branch}`], TEST_CLONE)).toBe(
      sha,
    );

    writeFileSync(join(folder, 'split.ts'), 'export const split = 2;\n');
    const second = await service.commit(folder, { branch, message: 'Round' });
    expect(fixtureGit(['rev-parse', `${second}^`], folder)).toBe(sha);
  });

  it('refuses a commit that would hold the env file (a .gitignore with !.env): nothing committed (matrix E3)', async () => {
    const { service, folder, baseCommit } = await ready({
      WORKSPACE_ENV_FILE: envFile,
    });
    writeFileSync(join(folder, '.gitignore'), 'node_modules/\n!.env\n');

    const error = await service
      .commit(folder, { branch, message: 'Un-ignore it' })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WorkspaceError);
    expect(error).toMatchObject({
      code: 'workspace-env-file',
      message:
        "the commit would hold the env file `.env` (the repo's `.gitignore` doesn't ignore it), so the bot didn't commit",
    });
    expect(fixtureGit(['rev-parse', 'HEAD'], folder)).toBe(baseCommit);
  });

  it('guards the env file’s name even with no env file configured (WP20)', async () => {
    const { service, folder, baseCommit } = await ready();
    writeFileSync(join(folder, '.env'), 'WRITTEN=by-the-coder\n');
    writeFileSync(join(folder, '.gitignore'), 'node_modules/\n!.env\n');

    await expect(
      service.commit(folder, { branch, message: 'x' }),
    ).rejects.toMatchObject({ code: 'workspace-env-file' });
    expect(fixtureGit(['rev-parse', 'HEAD'], folder)).toBe(baseCommit);
  });
});

describe('push as the bot (WGW6, WGW7)', () => {
  it('pushes the branch with its own fresh token: it lands on the remote, no token anywhere', async () => {
    const { service, folder, baseCommit, repo } = await ready();
    writeFileSync(join(folder, 'split.ts'), 'export const split = 1;\n');
    const sha = await service.commit(folder, { branch, message: 'Split' });
    const before = credentialCalls(repo);

    expect(await service.push(folder, { branch, baseCommit })).toBe(sha);

    expect(
      fixtureGit(['rev-parse', `refs/heads/${branch}`], TEST_GIT_REMOTE),
    ).toBe(sha);
    expect(credentialCalls(repo)).toBe(before + 1);
    expect(
      readFileSync(join(TEST_CLONE, '.git', 'config'), 'utf8'),
    ).not.toMatch(/extraheader|fake-push-token/);
  });

  it.each(['main', 'feature/x'])(
    'refuses to push %s, before git runs',
    async (name) => {
      const { service, folder, baseCommit } = await ready();
      const remoteBefore = fixtureGit(
        ['for-each-ref', 'refs/heads/'],
        TEST_GIT_REMOTE,
      );

      const error = await service
        .push(folder, { branch: name, baseCommit })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(WorkspaceError);
      expect(error).toMatchObject({
        code: 'workspace-push',
        message: `the bot pushes only \`agent/\` and \`smoke/\` branches and never \`main\`, so it didn't push \`${name}\``,
      });
      expect(fixtureGit(['for-each-ref', 'refs/heads/'], TEST_GIT_REMOTE)).toBe(
        remoteBefore,
      );
    },
  );

  it('refuses a change holding a secret, naming the kind and never the value', async () => {
    const { service, folder, baseCommit } = await ready();
    const token = `ghp_${'A1b2C3d4E5'.repeat(4)}`;
    writeFileSync(
      join(folder, 'config.ts'),
      `export const token = '${token}';\n`,
    );
    await service.commit(folder, { branch, message: 'Config' });

    const error = await service
      .push(folder, { branch, baseCommit })
      .catch((e: unknown) => e);

    expect(error).toMatchObject({
      code: 'workspace-push',
      message:
        "the change holds what looks like a secret (github-token), so the bot didn't push it",
    });
    expect((error as Error).message).not.toContain(token);
    expect(
      fixtureGit(['for-each-ref', `refs/heads/${branch}`], TEST_GIT_REMOTE),
    ).toBe('');
  });

  it('refuses a change holding a value of the env file', async () => {
    const { service, folder, baseCommit } = await ready({
      WORKSPACE_ENV_FILE: envFile,
    });
    writeFileSync(join(folder, 'notes.md'), 'the key is spec8-check-0001\n');
    await service.commit(folder, { branch, message: 'Notes' });

    const error = await service
      .push(folder, { branch, baseCommit })
      .catch((e: unknown) => e);

    expect(error).toMatchObject({
      code: 'workspace-push',
      message:
        "the change holds what looks like a secret (the env file's SANDBOX_TEST_SECRET), so the bot didn't push it",
    });
    expect((error as Error).message).not.toContain('spec8-check-0001');
  });

  it('never forces: a branch that moved on the remote is refused, and stays as it was', async () => {
    const { service, folder, baseCommit } = await ready();
    writeFileSync(join(folder, 'a.txt'), 'a\n');
    await service.commit(folder, { branch, message: 'A' });
    await service.push(folder, { branch, baseCommit });
    const tree = fixtureGit(['rev-parse', 'main^{tree}'], TEST_GIT_REMOTE);
    const theirs = fixtureGit(
      ['commit-tree', tree, '-p', 'main', '-m', 'Theirs'],
      TEST_GIT_REMOTE,
    );
    fixtureGit(['update-ref', `refs/heads/${branch}`, theirs], TEST_GIT_REMOTE);
    writeFileSync(join(folder, 'b.txt'), 'b\n');
    await service.commit(folder, { branch, message: 'B' });

    const error = await service
      .push(folder, { branch, baseCommit })
      .catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WorkspaceError);
    expect((error as Error).message).toMatch(
      /^GitHub refused the bot's push of `agent\/42-run-2-split-a-bill-evenly` \((fetch first|non-fast-forward)\)$/,
    );
    expect(
      fixtureGit(['rev-parse', `refs/heads/${branch}`], TEST_GIT_REMOTE),
    ).toBe(theirs);
  });
});

describe("spec 9's surface", () => {
  it('branchName is WG9’s', () => {
    expect(
      buildWorkspace().service.branchName(42, 2, 'Split a bill evenly'),
    ).toBe(branch);
  });

  it('runCommand runs a program with its arguments as given, the env values blanked', async () => {
    const { service, folder } = await ready({ WORKSPACE_ENV_FILE: envFile });
    const result = await service.runCommand(folder, 'node', [
      '-e',
      'console.log("a b", require("node:fs").readFileSync(".env", "utf8").trim())',
    ]);
    expect(result).toMatchObject({
      exitCode: 0,
      tail: 'a b SANDBOX_TEST_SECRET=[REDACTED: env SANDBOX_TEST_SECRET]',
    });
  });
});
