import { ConfigService } from '@nestjs/config';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from '../src/config/env.schema.js';
import { ProviderError } from '../src/contracts/provider-error.js';
import { WorkspaceError } from '../src/contracts/workspace-error.js';
import { GitRunner } from '../src/workspace/git-runner.js';
import { fixtureGit } from './git-fixture.js';
import { TEST_CLONE, TEST_GIT_REMOTE, TEST_WORKTREES } from './test-env.js';

// Spec 8, plan T4: the runner against the git fixture, with a developer's HOME that would break an unisolated git
// (signing on, a credential helper, global attributes and ignore files) and hooks in the clone that would fail.
describe('the git runner on the fixture (WGW4–WGW6, WP37)', () => {
  const home = mkdtempSync(join(tmpdir(), 'sdd-agent-dev-home-'));
  const markers = join(home, 'markers');
  const helperMarker = join(markers, 'credential-helper-asked');
  const hookMarker = join(markers, 'hook-ran');
  const hooks = join(TEST_CLONE, '.git', 'hooks');
  const folder = join(TEST_WORKTREES, '4-run-1');
  const remoteUrl = `file://${TEST_GIT_REMOTE}`;
  const runner = new GitRunner(
    new ConfigService<Env, true>({
      WORKSPACE_REPO_PATH: TEST_CLONE,
      WORKSPACE_WORKTREES_PATH: TEST_WORKTREES,
    }),
  );
  const savedHome = process.env.HOME;
  let originMain = '';
  let moved = '';
  let server: Server;

  beforeAll(() => {
    mkdirSync(markers);
    mkdirSync(join(home, '.config', 'git'), { recursive: true });
    writeFileSync(
      join(home, '.gitconfig'),
      [
        '[user]',
        '  name = Developer',
        '  email = dev@example.com',
        '[commit]',
        '  gpgsign = true',
        '[credential]',
        `  helper = "!f() { touch '${helperMarker}'; }; f"`,
        // WGW5: a global URL rewrite would send the bot's fetch elsewhere; only GIT_CONFIG_GLOBAL hides it.
        '[url "https://127.0.0.1:9/rewritten/"]',
        '  insteadOf = file://',
        '',
      ].join('\n'),
    );
    writeFileSync(join(home, '.config', 'git', 'attributes'), '* eol=crlf\n');
    writeFileSync(join(home, '.config', 'git', 'ignore'), 'scratch.txt\n');
    for (const hook of ['pre-commit', 'post-checkout']) {
      writeFileSync(
        join(hooks, hook),
        `#!/bin/sh\ntouch '${hookMarker}-${hook}'\nexit 1\n`,
        { mode: 0o755 },
      );
    }
    process.env.HOME = home;
    originMain = fixtureGit(
      ['rev-parse', 'refs/remotes/origin/main'],
      TEST_CLONE,
    );
    // `main` moved on the remote after the clone was made: a new commit on another branch.
    const tree = fixtureGit(['rev-parse', 'main^{tree}'], TEST_GIT_REMOTE);
    moved = fixtureGit(
      ['commit-tree', tree, '-p', 'main', '-m', 'Moved on'],
      TEST_GIT_REMOTE,
    );
    fixtureGit(['update-ref', 'refs/heads/t4-moved', moved], TEST_GIT_REMOTE);
  });

  afterAll(async () => {
    process.env.HOME = savedHome;
    if (existsSync(folder))
      fixtureGit(['worktree', 'remove', '--force', folder], TEST_CLONE);
    for (const hook of ['pre-commit', 'post-checkout'])
      rmSync(join(hooks, hook), { force: true });
    for (const ref of fixtureGit(
      ['for-each-ref', '--format=%(refname)', 'refs/sdd-agent/'],
      TEST_CLONE,
    ).split('\n'))
      if (ref) fixtureGit(['update-ref', '-d', ref], TEST_CLONE);
    fixtureGit(['update-ref', '-d', 'refs/heads/t4-moved'], TEST_GIT_REMOTE);
    rmSync(home, { recursive: true, force: true });
    await new Promise((resolve) =>
      server ? server.close(resolve) : resolve(undefined),
    );
  });

  it("fetches into the hidden ref: no FETCH_HEAD, the clone's origin/* and tags as they were", async () => {
    const commit = await runner.fetchBase(
      remoteUrl,
      'fake-push-token-1',
      't4-moved',
    );
    expect(commit).toBe(moved);
    expect(
      fixtureGit(['rev-parse', 'refs/sdd-agent/base/t4-moved'], TEST_CLONE),
    ).toBe(moved);
    expect(existsSync(join(TEST_CLONE, '.git', 'FETCH_HEAD'))).toBe(false);
    expect(
      fixtureGit(['rev-parse', 'refs/remotes/origin/main'], TEST_CLONE),
    ).toBe(originMain);
    expect(
      fixtureGit(
        ['for-each-ref', 'refs/tags/', 'refs/heads/t4-moved'],
        TEST_CLONE,
      ),
    ).toBe('');
    expect(fixtureGit(['status', '--porcelain'], TEST_CLONE)).toBe('');
  });

  it('commits in a worktree as the bot, unsigned, with no hook and none of the developer’s global files', async () => {
    await runner.run('clone', ['worktree', 'add', '--detach', folder, moved]);
    // WP37: the global `* eol=crlf` didn't apply to the checkout.
    expect(readFileSync(join(folder, 'README.md'), 'utf8')).toBe(
      '# Test repo\n',
    );
    writeFileSync(join(folder, 'notes.md'), 'one line\n');
    writeFileSync(
      join(folder, 'scratch.txt'),
      'the global ignore file is not the bot’s\n',
    );
    const { stdout: status } = await runner.run({ worktree: folder }, [
      'status',
      '--porcelain=v1',
      '--untracked-files=all',
    ]);
    expect(status.split('\n').filter(Boolean).sort()).toEqual([
      '?? notes.md',
      '?? scratch.txt',
    ]);
    await runner.run({ worktree: folder }, ['add', '-A']);
    await runner.run({ worktree: folder }, ['commit', '-m', 'Add notes'], {
      identity: {
        name: 'test-app[bot]',
        email: '1+test-app[bot]@users.noreply.github.com',
      },
    });

    expect(
      fixtureGit(['log', '-1', '--format=%an <%ae>|%cn <%ce>|%G?|%s'], folder),
    ).toBe(
      'test-app[bot] <1+test-app[bot]@users.noreply.github.com>|test-app[bot] <1+test-app[bot]@users.noreply.github.com>|N|Add notes',
    );
    expect(existsSync(`${hookMarker}-pre-commit`)).toBe(false);
    expect(existsSync(`${hookMarker}-post-checkout`)).toBe(false);
    expect(
      readFileSync(join(TEST_CLONE, '.git', 'config'), 'utf8'),
    ).not.toMatch(/extraheader|test-app/);
  });

  it('never asks a credential helper: a remote asking for a password is GitHub refusing (workspace-fetch)', async () => {
    server = createServer((_request, response) => {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="GitHub"' });
      response.end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const { port } = server.address() as AddressInfo;

    const error = await runner
      .fetchBase(
        `http://127.0.0.1:${port}/test-owner/test-repo.git`,
        'fake-push-token-2',
        'main',
      )
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceError);
    expect(error).toMatchObject({ code: 'workspace-fetch' });
    expect(existsSync(helperMarker)).toBe(false);
  });

  it('a branch the remote lacks → permanent workspace-fetch', async () => {
    const error = await runner
      .fetchBase(remoteUrl, 'fake-push-token-3', 'no-such-branch')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WorkspaceError);
    expect(error).toMatchObject({
      code: 'workspace-fetch',
      message:
        "GitHub refused the bot's fetch of `no-such-branch`: the branch doesn't exist or the App can't read the repo",
    });
  });

  it('a remote that answers nothing → transient (retried, then provider-error)', async () => {
    const error = await runner
      .fetchBase('https://127.0.0.1:9/x.git', 'fake-push-token-4', 'main')
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'transient' });
  });
});
