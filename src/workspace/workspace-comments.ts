// Spec 8 (WG3, WGW9, WGW20, plan WP5): the bodies of the workspace's work-result stops (`WS_DIRTY`, `WS_SETUP_FAILED`).
// Spec 5 adds its marker above and its restart bullet below, so each body ends with its `/retry` bullet. Files are `*`
// bullets and steps `-` (two markers, two lists). No local path: folders by name, paths in the setup command's output
// shortened. Every comment passes the secret scanner at the port; the output was blanked and scanned before. Pure.
import type { FolderChanges } from './worktrees.service.js';

/** WG3: files a `WS_DIRTY` body lists before "and N more". */
const MAX_LISTED = 20;
/** WGW9: files a `workspace-setup-changed` body names. */
const MAX_NAMED = 5;

/** WGW20: each local folder in its forms (as configured, and its real path when it differs). */
export interface LocalPaths {
  worktrees: string[];
  home: string[];
}

/** WG3: the run's folder holds uncommitted changes. */
export function dirtyBody(input: {
  run: number;
  folder: string;
  changes: FolderChanges;
}): string {
  const files = [
    ...input.changes.changed.map((file) => `* Changed: ${codeSpan(file)}`),
    ...input.changes.added.map((file) => `* New: ${codeSpan(file)}`),
  ];
  const more = files.length - MAX_LISTED;
  return [
    `⚠️ **Run ${input.run} stopped before coding:** the bot's worktree for this run (folder ${codeSpan(input.folder)} ` +
      "in `WORKSPACE_WORKTREES_PATH`) has uncommitted changes, so the bot didn't start. It never discards changes.",
    '',
    ...files.slice(0, MAX_LISTED),
    ...(more > 0 ? [`* and ${more} more`] : []),
    '',
    '- Look at them in that folder, then commit, stash or discard them, or remove the folder ' +
      `(\`git worktree remove --force <folder>\` from your clone). Then comment \`/retry\` to continue run ${input.run}.`,
  ].join('\n');
}

/** WGW9: the setup command failed or ran out of time; `tail` is its last lines, blanked and scanned. */
export function setupFailedBody(input: {
  run: number;
  folder: string;
  command: string;
  exitCode: number | null;
  timedOut: boolean;
  tail: string;
  paths: LocalPaths;
}): string {
  const what = input.timedOut
    ? "didn't finish within 15 minutes"
    : `failed (exit code ${input.exitCode})`;
  const head =
    `⚠️ **Run ${input.run} stopped before coding:** the setup command ${codeSpan(input.command)} ${what} in the ` +
    `bot's worktree ${codeSpan(input.folder)}. Its last lines:`;
  const output = shortenPaths(input.tail, input.paths);
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(output) + 1));
  return [
    ...(output === ''
      ? [`${head} (no output)`]
      : [head, '', `${fence}text`, output, fence]),
    '',
    "- Fix it on the bot's machine (the command is `WORKSPACE_SETUP_COMMAND`), then comment `/retry` to continue " +
      `run ${input.run}.`,
  ].join('\n');
}

/**
 * WGW9: the setup command changed files in the worktree; the folder is kept, so the person removes it first. With no
 * setup command (`command` null), the checkout itself showed changes (a repo's own `.gitattributes`, say).
 */
export function setupChangedBody(input: {
  run: number;
  folder: string;
  command: string | null;
  changes: FolderChanges;
}): string {
  const files = [...input.changes.changed, ...input.changes.added];
  const more = files.length - MAX_NAMED;
  const named =
    files.slice(0, MAX_NAMED).map(codeSpan).join(', ') +
    (more > 0 ? ` and ${more} more` : '');
  const removeThenRetry =
    `remove the folder (\`git worktree remove --force <folder>\` from your clone), then comment \`/retry\` to ` +
    `continue run ${input.run}.`;
  if (input.command === null)
    return [
      `⚠️ **Run ${input.run} stopped before coding:** the bot's new worktree ${codeSpan(input.folder)} showed changes ` +
        `right after its checkout: ${named}. The Coder would commit them, so the bot didn't start.`,
      '',
      `- Look at how the repo's files check out (its \`.gitattributes\`, for example), ${removeThenRetry}`,
    ].join('\n');
  return [
    `⚠️ **Run ${input.run} stopped before coding:** the setup command ${codeSpan(input.command)} changed files in ` +
      `the bot's worktree ${codeSpan(input.folder)}: ${named}. The Coder would commit them, so the bot didn't start.`,
    '',
    `- Use a command that changes nothing (e.g. \`npm ci\`) in \`WORKSPACE_SETUP_COMMAND\`, ${removeThenRetry}`,
  ].join('\n');
}

/**
 * WGW20: the worktrees folder → `<WORKSPACE_WORKTREES_PATH>` first (it usually sits in the home folder), then the home
 * folder → `~`; longest form first, and only a whole folder name (`/Users/you` never shortens `/Users/you2`).
 */
export function shortenPaths(text: string, paths: LocalPaths): string {
  const replace = (from: string[], to: string, value: string) =>
    [...from]
      .filter((path) => path !== '')
      .sort((a, b) => b.length - a.length)
      .reduce(
        (result, path) =>
          result.replace(
            new RegExp(`${escapeRegExp(path)}(?![A-Za-z0-9._-])`, 'g'),
            to,
          ),
        value,
      );
  return replace(
    paths.home,
    '~',
    replace(paths.worktrees, '<WORKSPACE_WORKTREES_PATH>', text),
  );
}

/** A code span as long as it must be (WP5): longer than any backtick run inside, padded when it starts or ends with one. */
function codeSpan(text: string): string {
  const ticks = '`'.repeat(longestBacktickRun(text) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

function longestBacktickRun(text: string): number {
  return (text.match(/`+/g) ?? []).reduce(
    (longest, run) => Math.max(longest, run.length),
    0,
  );
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
