import { describe, expect, it } from 'vitest';
import { stopComment } from '../workflow/workflow-comments.js';
import {
  dirtyBody,
  queuedComment,
  setupChangedBody,
  setupFailedBody,
  shortenPaths,
  type LocalPaths,
} from './workspace-comments.js';

// Spec 8 (WG3, WGW9, WGW20, plan WP5): the bodies of the workspace's two work-result stops.
const PATHS: LocalPaths = {
  worktrees: ['/Users/you/Projects/sdd-agent-worktrees'],
  home: ['/Users/you'],
};
const RUN = { id: 'run-1', number: 1, lane: 'code-only' as const };

/** Spec 5's stop comment around a body, as the router posts it. */
const posted = (body: string, cause = 'workspace-setup') =>
  stopComment(RUN, 1, { kind: 'work-result', cause, body });

/** Every non-empty line once: spec 5's restart bullet is added, never a second copy of a line. */
function expectNoLineTwice(comment: string): void {
  const lines = comment.split('\n').filter((line) => line.trim() !== '');
  expect(new Set(lines).size).toBe(lines.length);
}

describe('dirtyBody (WG3, WP5)', () => {
  it('the folder by name, Changed then New as `*` bullets, then the `/retry` bullet as `-`', () => {
    const body = dirtyBody({
      run: 1,
      folder: '7-run-1',
      changes: { changed: ['src/split.ts'], added: ['scratch.txt'] },
    });

    expect(body).toBe(
      [
        "⚠️ **Run 1 stopped before coding:** the bot's worktree for this run (folder `7-run-1` in " +
          "`WORKSPACE_WORKTREES_PATH`) has uncommitted changes, so the bot didn't start. It never discards changes.",
        '',
        '* Changed: `src/split.ts`',
        '* New: `scratch.txt`',
        '',
        '- Look at them in that folder, then commit, stash or discard them, or remove the folder ' +
          '(`git worktree remove --force <folder>` from your clone). Then comment `/retry` to continue run 1.',
      ].join('\n'),
    );
  });

  it('at most 20 files, then "and N more"', () => {
    const body = dirtyBody({
      run: 2,
      folder: '9-run-2',
      changes: {
        changed: Array.from({ length: 15 }, (_, i) => `c${i}.ts`),
        added: Array.from({ length: 10 }, (_, i) => `n${i}.txt`),
      },
    });

    const files = body.split('\n').filter((line) => line.startsWith('* '));
    expect(files).toHaveLength(21);
    expect(files[14]).toBe('* Changed: `c14.ts`');
    expect(files[19]).toBe('* New: `n4.txt`');
    expect(files[20]).toBe('* and 5 more');
  });

  it('a file name with backticks gets a longer code span', () => {
    const body = dirtyBody({
      run: 1,
      folder: '7-run-1',
      changes: { changed: [], added: ['odd`name.md', '`edge'] },
    });

    expect(body).toContain('* New: ``odd`name.md``');
    expect(body).toContain('* New: `` `edge ``');
  });

  it('posted: the `/retry` bullet, then spec 5’s restart bullet; no line twice', () => {
    const comment = posted(
      dirtyBody({
        run: 1,
        folder: '7-run-1',
        changes: { changed: ['a.ts'], added: [] },
      }),
      'workspace-dirty',
    );
    const lines = comment.split('\n');

    expect(lines.at(-3)).toMatch(
      /^- Look at them .*`\/retry` to continue run 1\.$/,
    );
    expect(lines.at(-1)).toBe(
      '- To start again from scratch: remove the `workflow: code-only` label and add it again.',
    );
    expectNoLineTwice(comment);
  });
});

describe('setupFailedBody (WGW9, WGW20)', () => {
  const failed = (
    tail: string,
    more: Partial<Parameters<typeof setupFailedBody>[0]> = {},
  ) =>
    setupFailedBody({
      run: 1,
      folder: '7-run-1',
      command: 'npm ci',
      exitCode: 1,
      timedOut: false,
      tail,
      paths: PATHS,
      ...more,
    });

  it('the command, the exit code, the folder by name, the last lines in a text fence, the `/retry` bullet', () => {
    expect(failed('npm ERR! code E404\nnpm ERR! 404 Not Found')).toBe(
      [
        "⚠️ **Run 1 stopped before coding:** the setup command `npm ci` failed (exit code 1) in the bot's " +
          'worktree `7-run-1`. Its last lines:',
        '',
        '```text',
        'npm ERR! code E404',
        'npm ERR! 404 Not Found',
        '```',
        '',
        "- Fix it on the bot's machine (the command is `WORKSPACE_SETUP_COMMAND`), then comment `/retry` to " +
          'continue run 1.',
      ].join('\n'),
    );
  });

  it('a fence longer than any backtick run in the output', () => {
    const body = failed('before\n```\ninside\n````\nafter');
    expect(body).toContain(
      '\n`````text\nbefore\n```\ninside\n````\nafter\n`````\n',
    );
  });

  it('local paths: the worktrees folder first, then the home folder; a longer name is left alone', () => {
    const body = failed(
      [
        'npm ERR! path /Users/you/Projects/sdd-agent-worktrees/7-run-1/node_modules/x',
        'npm ERR! A complete log of this run can be found in: /Users/you/.npm/_logs/debug-0.log',
        'npm ERR! other user: /Users/you2/x',
      ].join('\n'),
    );

    expect(body).toContain(
      'npm ERR! path <WORKSPACE_WORKTREES_PATH>/7-run-1/node_modules/x',
    );
    expect(body).toContain('found in: ~/.npm/_logs/debug-0.log');
    expect(body).toContain('other user: /Users/you2/x');
    expect(body).not.toContain('/Users/you/');
  });

  it('an env value the runner blanked stays blanked', () => {
    expect(failed('API_TOKEN=[REDACTED: env API_TOKEN]')).toContain(
      '\nAPI_TOKEN=[REDACTED: env API_TOKEN]\n',
    );
  });

  it('no output → "(no output)"; the time ran out → "didn’t finish within 15 minutes"', () => {
    expect(failed('')).toContain(
      "failed (exit code 1) in the bot's worktree `7-run-1`. Its last lines: (no output)",
    );
    expect(failed('')).not.toContain('```');
    expect(
      failed('still installing', { exitCode: null, timedOut: true }),
    ).toContain(
      "the setup command `npm ci` didn't finish within 15 minutes in the bot's worktree `7-run-1`.",
    );
  });

  it('posted: the `/retry` bullet, then spec 5’s restart bullet; no line twice', () => {
    const comment = posted(failed('line 1\nline 2'));
    expect(comment.split('\n').at(-3)).toMatch(
      /^- Fix it on the bot's machine/,
    );
    expectNoLineTwice(comment);
  });
});

describe('setupChangedBody (WGW9)', () => {
  it('up to five files, the folder by name; the `/retry` bullet says to remove the kept folder', () => {
    const body = setupChangedBody({
      run: 1,
      folder: '7-run-1',
      command: 'npm install',
      changes: {
        changed: ['package-lock.json', 'a', 'b'],
        added: ['c', 'd', 'e', 'f'],
      },
    });

    expect(body).toBe(
      [
        "⚠️ **Run 1 stopped before coding:** the setup command `npm install` changed files in the bot's worktree " +
          '`7-run-1`: `package-lock.json`, `a`, `b`, `c`, `d` and 2 more. The Coder would commit them, so the bot ' +
          "didn't start.",
        '',
        '- Use a command that changes nothing (e.g. `npm ci`) in `WORKSPACE_SETUP_COMMAND`, remove the folder ' +
          '(`git worktree remove --force <folder>` from your clone), then comment `/retry` to continue run 1.',
      ].join('\n'),
    );
    expectNoLineTwice(posted(body, 'workspace-setup-changed'));
  });
});

describe('setupChangedBody with no setup command', () => {
  it('the checkout itself showed changes: no empty command, the same `/retry` bullet shape', () => {
    const body = setupChangedBody({
      run: 1,
      folder: '7-run-1',
      command: null,
      changes: { changed: ['data.csv'], added: [] },
    });

    expect(body).toContain(
      "the bot's new worktree `7-run-1` showed changes right after its checkout: `data.csv`.",
    );
    expect(body).not.toContain('``');
    expect(body.split('\n').at(-1)).toMatch(
      /remove the folder .* then comment `\/retry` to continue run 1\.$/,
    );
  });
});

describe('shortenPaths (WGW20)', () => {
  it('every form of each folder; the worktrees folder before the home folder that holds it', () => {
    expect(
      shortenPaths('/private/var/w/7-run-1 /var/w/7-run-1 /Users/you', {
        worktrees: ['/var/w', '/private/var/w'],
        home: ['/Users/you'],
      }),
    ).toBe(
      '<WORKSPACE_WORKTREES_PATH>/7-run-1 <WORKSPACE_WORKTREES_PATH>/7-run-1 ~',
    );
  });
});

describe('queuedComment (WG2, WGW14, plan WP4)', () => {
  const URL = 'https://github.com/o/r/issues/2#issuecomment-9';
  const queued = (over: Partial<Parameters<typeof queuedComment>[0]>) =>
    queuedComment({
      jobId: 'job-1',
      run: 1,
      approveUrl: URL,
      afterRetry: false,
      holder: { issue: '#1' },
      ahead: 0,
      ...over,
    });
  const text = (body: string) => body.split('\n').slice(1).join('\n');

  it('its marker names the job row', () => {
    expect(queued({}).split('\n')[0]).toBe(
      '<!-- sdd-agent:workspace-queued:job-1 -->',
    );
  });

  it('(a) the holder named, none ahead', () => {
    expect(text(queued({}))).toBe(
      `⏳ [Your \`/approve\`](${URL}) counts. The bot codes one issue at a time and is coding #1 now. This issue's ` +
        "code starts right after it, so there's nothing to do.",
    );
  });

  it('(b) the holder named, 1 and 2 ahead', () => {
    expect(text(queued({ ahead: 1 }))).toBe(
      `⏳ [Your \`/approve\`](${URL}) counts. The bot codes one issue at a time and is coding #1 now; 1 more ` +
        "approval is ahead of this one. This issue's code starts by itself, so there's nothing to do.",
    );
    expect(text(queued({ ahead: 2 }))).toContain(
      'is coding #1 now; 2 more approvals are ahead of this one.',
    );
  });

  it('(c) the holder not named', () => {
    expect(text(queued({ holder: 'unnamed' }))).toBe(
      `⏳ [Your \`/approve\`](${URL}) counts. The bot codes one issue at a time and is busy with another coding ` +
        "job. This issue's code starts right after it, so there's nothing to do.",
    );
    expect(text(queued({ holder: 'unnamed', ahead: 1 }))).toContain(
      'is busy with another coding job; 1 more approval is ahead of this one.',
    );
  });

  it('(d) no job running yet, N ahead', () => {
    expect(text(queued({ holder: null, ahead: 1 }))).toBe(
      `⏳ [Your \`/approve\`](${URL}) counts. The bot codes one issue at a time; 1 approval is ahead of this one. ` +
        "This issue's code starts by itself, so there's nothing to do.",
    );
    expect(text(queued({ holder: null, ahead: 2 }))).toContain(
      '; 2 approvals are ahead of this one.',
    );
  });

  it('(e) after a `/retry` (WP28): the run continues, no link, the three holders', () => {
    expect(text(queued({ afterRetry: true, run: 2 }))).toBe(
      "⏳ Run 2 continues after the bot's current coding job (#1). This issue's code starts right after it, so " +
        "there's nothing to do.",
    );
    expect(text(queued({ afterRetry: true, run: 2, ahead: 1 }))).toBe(
      "⏳ Run 2 continues after the bot's current coding job (#1); 1 more approval is ahead of this one. This " +
        "issue's code starts by itself, so there's nothing to do.",
    );
    expect(text(queued({ afterRetry: true, run: 2, holder: 'unnamed' }))).toBe(
      "⏳ Run 2 continues after the bot's current coding job. This issue's code starts right after it, so " +
        "there's nothing to do.",
    );
    expect(
      text(queued({ afterRetry: true, run: 2, holder: null, ahead: 1 })),
    ).toBe(
      "⏳ Run 2 continues after the approvals ahead of it. This issue's code starts by itself, so there's " +
        'nothing to do.',
    );
    expect(queued({ afterRetry: true })).not.toContain(URL);
  });

  it('no link when the event has none (spec 2’s signed test requests)', () => {
    expect(text(queued({ approveUrl: undefined }))).toMatch(
      /^⏳ Your `\/approve` counts\. /,
    );
  });
});
