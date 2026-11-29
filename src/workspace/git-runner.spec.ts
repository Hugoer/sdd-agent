import { ConfigService } from '@nestjs/config';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../config/env.schema.js';
import { ProviderError } from '../contracts/provider-error.js';
import { WorkspaceError } from '../contracts/workspace-error.js';
import {
  fetchFailure,
  GitError,
  pushFailure,
  GitRefusedError,
  GitRunner,
  type GitPlace,
} from './git-runner.js';

// No real git runs here: a fake `git` first on PATH records each call's arguments, environment and folder.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'git-runner-')));
const bin = join(root, 'bin');
const out = join(root, 'out');
const clone = join(root, 'clone');
const worktrees = join(root, 'worktrees');
const runFolder = join(worktrees, '42-run-2');
mkdirSync(bin);
mkdirSync(out);
mkdirSync(join(clone, '.git'), { recursive: true });
mkdirSync(runFolder, { recursive: true });
writeFileSync(
  join(bin, 'git'),
  `#!/usr/bin/env node
const fs = require('node:fs');
const out = ${JSON.stringify(out)};
fs.appendFileSync(out + '/calls.jsonl', JSON.stringify({ args: process.argv.slice(2), env: process.env, cwd: process.cwd() }) + '\\n');
let code = 0;
try { code = Number(fs.readFileSync(out + '/exit', 'utf8')); } catch {}
try { process.stderr.write(fs.readFileSync(out + '/stderr', 'utf8')); } catch {}
process.exit(code);
`,
);
chmodSync(join(bin, 'git'), 0o755);

interface Call {
  args: string[];
  env: Record<string, string>;
  cwd: string;
}

function calls(): Call[] {
  const file = join(out, 'calls.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Call);
}

const runner = new GitRunner(
  new ConfigService<Env, true>({
    WORKSPACE_REPO_PATH: clone,
    WORKSPACE_WORKTREES_PATH: worktrees,
  }),
);

const ISOLATION = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'credential.helper=',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'gc.auto=0',
  '-c',
  'maintenance.auto=false',
  '-c',
  'core.attributesFile=/dev/null',
  '-c',
  `core.excludesFile=${join(worktrees, '.sdd-agent-ignore')}`,
];
const URL = 'https://github.com/test-owner/test-repo.git';
// Token-shaped, so built at run time, never written as a literal (as in the scanner's spec).
const TOKEN = ['gh', 's_', 'unitTestToken0123456789abcdefABCDEF'].join('');
const FETCH = [
  'fetch',
  '--no-tags',
  '--no-write-fetch-head',
  URL,
  '+refs/heads/main:refs/sdd-agent/base/main',
];
const worktree = { worktree: runFolder };

const saved = { ...process.env };
beforeEach(() => {
  rmSync(join(out, 'calls.jsonl'), { force: true });
  rmSync(join(out, 'exit'), { force: true });
  rmSync(join(out, 'stderr'), { force: true });
  process.env.PATH = `${bin}:${saved.PATH ?? ''}`;
  // Canaries: the bot's own secrets sit in its environment.
  process.env.GOOGLE_API_KEY = 'canary-google-key';
  process.env.DATABASE_URL = 'postgresql://canary@localhost/db';
  process.env.SSH_AUTH_SOCK = '/private/tmp/canary-agent.sock';
  process.env.GIT_DIR = '/canary/.git';
});
afterEach(() => {
  process.env = { ...saved };
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('GitRunner.run: what git gets', () => {
  it('passes the isolation settings first, then the command; in a worktree it runs there', async () => {
    await runner.run(worktree, ['status', '--porcelain=v1', '-z']);
    const [call] = calls();
    expect(call.args).toEqual([...ISOLATION, 'status', '--porcelain=v1', '-z']);
    expect(call.cwd).toBe(runFolder);
  });

  it("runs a clone command through the clone's git folder, never in its working tree", async () => {
    await runner.run('clone', ['worktree', 'list', '--porcelain']);
    const [call] = calls();
    expect(call.args).toEqual([
      ...ISOLATION,
      `--git-dir=${join(clone, '.git')}`,
      'worktree',
      'list',
      '--porcelain',
    ]);
    expect(call.cwd).toBe(join(clone, '.git'));
  });

  it('runs check-ref-format and --version outside any repository', async () => {
    await runner.run('none', [
      'check-ref-format',
      '--branch',
      'agent/42-run-2',
    ]);
    await runner.run('none', ['--version']);
    expect(calls().map(({ cwd }) => cwd)).toEqual(['/', '/']);
  });

  it("gives git no variable of the bot's process beyond WGW8's list (canaries)", async () => {
    await runner.run(worktree, ['status']);
    const [{ env }] = calls();
    const text = JSON.stringify(env);
    expect(text).not.toContain('canary');
    expect(env).not.toHaveProperty('SSH_AUTH_SOCK');
    expect(env).not.toHaveProperty('GIT_DIR');
    expect(env).toMatchObject({
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      CI: 'true',
      NO_COLOR: '1',
      TERM: 'dumb',
    });
    expect(env).not.toHaveProperty('GIT_CONFIG_COUNT');
    expect(env).not.toHaveProperty('GIT_AUTHOR_NAME');
  });

  it('passes the token only through GIT_CONFIG_VALUE_0, as basic x-access-token, never as an argument', async () => {
    await runner.run('clone', FETCH, { token: TOKEN });
    const [{ args, env }] = calls();
    const basic = Buffer.from(`x-access-token:${TOKEN}`).toString('base64');
    expect(args.join(' ')).not.toContain(TOKEN);
    expect(args.join(' ')).not.toContain(basic);
    expect(env).toMatchObject({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
    });
    const others = Object.entries(env).filter(
      ([name]) => name !== 'GIT_CONFIG_VALUE_0',
    );
    expect(JSON.stringify(others)).not.toContain(basic);
    expect(JSON.stringify(env)).not.toContain(TOKEN);
  });

  it('sets the identity only on commit, as author and committer', async () => {
    await runner.run(worktree, ['commit', '-m', 'Add the file'], {
      identity: {
        name: 'test-app[bot]',
        email: '1+test-app[bot]@users.noreply.github.com',
      },
    });
    expect(calls()[0].env).toMatchObject({
      GIT_AUTHOR_NAME: 'test-app[bot]',
      GIT_AUTHOR_EMAIL: '1+test-app[bot]@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'test-app[bot]',
      GIT_COMMITTER_EMAIL: '1+test-app[bot]@users.noreply.github.com',
    });
  });

  it('turns a failure into a GitError with the exit code and git’s error text', async () => {
    writeFileSync(join(out, 'exit'), '128');
    writeFileSync(join(out, 'stderr'), 'fatal: not a git repository\nmore\n');
    const error = await runner
      .run(worktree, ['status'])
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitError);
    expect(error).toMatchObject({
      exitCode: 128,
      timedOut: false,
      args: ['status'],
      message: 'git status failed (exit code 128): fatal: not a git repository',
    });
  });
});

describe('GitRunner.run: what it refuses before git runs (WP31)', () => {
  const outside = join(root, 'elsewhere');
  it.each<
    [
      string,
      GitPlace,
      string[],
      { token?: string; identity?: { name: string; email: string } }?,
    ]
  >([
    [
      'an option before the command',
      worktree,
      ['-c', 'core.hooksPath=x', 'status'],
    ],
    ['another git folder', worktree, ['--git-dir=/x/.git', 'status']],
    ['nothing', worktree, []],
    ['a token on a local command', worktree, ['status'], { token: TOKEN }],
    [
      'the identity on a push',
      worktree,
      ['push', URL, 'agent/x:refs/heads/agent/x'],
      { identity: { name: 'a', email: 'b' } },
    ],
    ['a repository command with no repository', 'none', ['status']],
    ['status in the clone', 'clone', ['status']],
    ['checkout in the clone', 'clone', ['checkout', 'main']],
    ['reset --hard in the clone', 'clone', ['reset', '--hard']],
    ['clean in the clone', 'clone', ['clean', '-fdx']],
    ['branch -D in the clone', 'clone', ['branch', '-D', 'wip']],
    ['push from the clone', 'clone', ['push', URL, 'main:refs/heads/main']],
    ['worktree prune', 'clone', ['worktree', 'prune']],
    [
      'worktree add --force',
      'clone',
      ['worktree', 'add', '--force', '--detach', runFolder, 'abc123'],
    ],
    [
      'worktree add -f',
      'clone',
      ['worktree', 'add', '-f', '--detach', runFolder, 'abc123'],
    ],
    [
      'worktree remove --force',
      'clone',
      ['worktree', 'remove', '--force', runFolder],
    ],
    [
      'worktree add outside the worktrees folder',
      'clone',
      ['worktree', 'add', '--detach', join(outside, '42-run-2'), 'abc123'],
    ],
    [
      'worktree remove of a folder that escapes it',
      'clone',
      ['worktree', 'remove', join(worktrees, '..', 'clone')],
    ],
    [
      'worktree add of the bot’s own folder',
      'clone',
      ['worktree', 'add', '--detach', join(worktrees, '.sdd-agent'), 'abc123'],
    ],
    [
      'worktree add on a branch',
      'clone',
      ['worktree', 'add', runFolder, 'main'],
    ],
    ['a config write', 'clone', ['config', 'user.name', 'someone']],
    ['config --unset', 'clone', ['config', '--unset', 'user.name']],
    ['config --add', 'clone', ['config', '--add', 'remote.origin.fetch', 'x']],
    [
      'a fetch into a branch',
      'clone',
      [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        URL,
        '+refs/heads/main:refs/heads/main',
      ],
    ],
    [
      'a fetch into origin/*',
      'clone',
      [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        URL,
        '+refs/heads/main:refs/remotes/origin/main',
      ],
    ],
    [
      'a fetch that writes FETCH_HEAD',
      'clone',
      ['fetch', '--no-tags', URL, '+refs/heads/main:refs/sdd-agent/base/main'],
    ],
    [
      'a fetch with tags',
      'clone',
      [
        'fetch',
        '--no-write-fetch-head',
        URL,
        '+refs/heads/main:refs/sdd-agent/base/main',
      ],
    ],
    [
      'a fetch from a local path',
      'clone',
      [
        'fetch',
        '--no-tags',
        '--no-write-fetch-head',
        '/Users/you/clone',
        '+refs/heads/main:refs/sdd-agent/base/main',
      ],
    ],
    ['reset --hard in a worktree', worktree, ['reset', '--hard']],
    ['clean in a worktree', worktree, ['clean', '-fd']],
    ['branch -D in a worktree', worktree, ['branch', '-D', 'wip']],
    ['branch -d in a worktree', worktree, ['branch', '-d', 'wip']],
    ['checkout in a worktree', worktree, ['checkout', 'wip']],
    ['switch -C (resets a branch)', worktree, ['switch', '-C', 'agent/x']],
    ['worktree prune from a worktree', worktree, ['worktree', 'prune']],
    [
      'update-ref (refs are shared)',
      worktree,
      ['update-ref', '-d', 'refs/heads/main'],
    ],
    [
      'a config write (settings are shared)',
      worktree,
      ['config', 'user.name', 'someone'],
    ],
    ['stash clear (stashes are shared)', worktree, ['stash', 'clear']],
    ['remote set-url', worktree, ['remote', 'set-url', 'origin', URL]],
    ['a fetch from a worktree', worktree, FETCH],
    [
      'add --force (would stage the env file)',
      worktree,
      ['add', '--force', '.env'],
    ],
    ['add -f', worktree, ['add', '-f', '.env']],
    ['a signed commit', worktree, ['commit', '-S', '-m', 'x']],
    [
      'push --force',
      worktree,
      ['push', '--force', URL, 'agent/x:refs/heads/agent/x'],
    ],
    ['push -f', worktree, ['push', '-f', URL, 'agent/x:refs/heads/agent/x']],
    ['push --delete', worktree, ['push', '--delete', URL, 'agent/x']],
    ['a + refspec', worktree, ['push', URL, '+agent/x:refs/heads/agent/x']],
    ['a deleting refspec', worktree, ['push', URL, ':refs/heads/main']],
    ['a glob refspec', worktree, ['push', URL, 'refs/heads/*:refs/heads/*']],
    [
      'a push to a local path',
      worktree,
      ['push', clone, 'agent/x:refs/heads/agent/x'],
    ],
    ['the clone as a worktree', { worktree: clone }, ['status']],
    ['the worktrees folder itself', { worktree: worktrees }, ['status']],
    ['a folder elsewhere', { worktree: tmpdir() }, ['status']],
  ])('%s', async (_name, place, args, options) => {
    await expect(runner.run(place, args, options)).rejects.toBeInstanceOf(
      GitRefusedError,
    );
    expect(calls()).toEqual([]);
  });

  it.each<[string, GitPlace, string[]]>([
    [
      'worktree add --detach of a run folder',
      'clone',
      ['worktree', 'add', '--detach', runFolder, 'abc123'],
    ],
    [
      'worktree remove of a run folder that is gone (WP36)',
      'clone',
      ['worktree', 'remove', join(worktrees, '7-run-1')],
    ],
    [
      'config --get-regexp with --show-origin',
      'clone',
      ['config', '--show-origin', '--get-regexp', 'url\\..*\\.insteadof'],
    ],
    ['rev-parse in the clone', 'clone', ['rev-parse', '--is-bare-repository']],
    ['add -A', worktree, ['add', '-A']],
    ['switch -c', worktree, ['switch', '-c', 'agent/42-run-2-x']],
    ['branch --show-current', worktree, ['branch', '--show-current']],
    ['diff', worktree, ['diff', '--no-ext-diff', 'abc...agent/x']],
    [
      'a push of a branch',
      worktree,
      ['push', URL, 'agent/42-run-2:refs/heads/agent/42-run-2'],
    ],
    [
      'check-ref-format in a worktree',
      worktree,
      ['check-ref-format', '--branch', 'agent/x'],
    ],
  ])('allows %s', async (_name, place, args) => {
    await runner.run(place, args);
    expect(calls()).toHaveLength(1);
  });
});

describe('fetchFailure (WP17, the plan’s git probe texts)', () => {
  const failed = (stderr: string, timedOut = false) =>
    new GitError(['fetch'], timedOut ? null : 128, stderr, timedOut);

  it.each([
    "fatal: couldn't find remote ref refs/heads/sdd-agent-probe-missing-20261129121020",
    "remote: Repository not found.\nfatal: repository 'https://github.com/Hugoer/sdd-agent-probe-missing-20261129121020.git/' not found",
    "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
    "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403",
    "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 404",
    "remote: Invalid username or token. Password authentication is not supported for Git operations.\nfatal: Authentication failed for 'https://github.com/o/r.git/'",
  ])('GitHub refused → permanent workspace-fetch: %s', (stderr) => {
    const error = fetchFailure(failed(stderr), 'main');
    expect(error).toBeInstanceOf(WorkspaceError);
    expect(error).toMatchObject({
      code: 'workspace-fetch',
      message:
        "GitHub refused the bot's fetch of `main`: the branch doesn't exist or the App can't read the repo",
    });
  });

  it.each([
    "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com",
    "fatal: unable to access 'https://127.0.0.1:9/x.git/': Failed to connect to 127.0.0.1 port 9 after 0 ms: Couldn't connect to server",
    "fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 502",
    'error: RPC failed; curl 56 Recv failure: Connection reset by peer',
  ])('anything else → transient: %s', (stderr) => {
    const error = fetchFailure(failed(stderr), 'main');
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({
      kind: 'transient',
      message:
        "the bot's fetch of `main` from GitHub failed (the network or GitHub)",
    });
  });

  it('a fetch that ran out of time is transient, whatever it printed', () => {
    expect(
      fetchFailure(failed("fatal: couldn't find remote ref x", true), 'main'),
    ).toBeInstanceOf(ProviderError);
  });

  it('leaves an error that is not git’s as it is', () => {
    const refused = new GitRefusedError('fetch', 'x');
    expect(fetchFailure(refused, 'main')).toBe(refused);
  });

  it("never posts git's own text (it may hold paths)", () => {
    const error = fetchFailure(
      failed("fatal: couldn't find remote ref refs/heads/x in /Users/you"),
      'main',
    );
    expect(error.message).not.toContain('/Users');
  });
});

describe('pushFailure (WGW7, WGW26)', () => {
  const failed = (stderr: string, timedOut = false) =>
    new GitError(['push'], timedOut ? null : 1, stderr, timedOut);

  it.each([
    [
      " ! [rejected]        agent/x -> agent/x (fetch first)\nerror: failed to push some refs to 'https://github.com/o/r.git'",
      "GitHub refused the bot's push of `agent/x` (fetch first)",
    ],
    [
      ' ! [rejected]        agent/x -> agent/x (non-fast-forward)',
      "GitHub refused the bot's push of `agent/x` (non-fast-forward)",
    ],
    [
      ' ! [remote rejected] agent/x -> agent/x (protected branch hook declined)',
      "GitHub refused the bot's push of `agent/x` (protected branch hook declined)",
    ],
    [
      "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      "GitHub refused the bot's push of `agent/x`",
    ],
  ])('a refusal → permanent workspace-push: %s', (stderr, message) => {
    const error = pushFailure(failed(stderr), 'agent/x');
    expect(error).toBeInstanceOf(WorkspaceError);
    expect(error).toMatchObject({ code: 'workspace-push', message });
  });

  it('the network → transient', () => {
    const error = pushFailure(
      failed(
        "fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com",
      ),
      'agent/x',
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ kind: 'transient' });
  });
});
