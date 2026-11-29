// Spec 8 (WG9, WGW16): the run's folder and branch names. The branch is created by the Coder's first commit
// (spec 9), from the issue's title at that moment.
import { GitError, type GitRunner } from './git-runner.js';

const SLUG_MAX = 40;

/** The run's folder in `WORKSPACE_WORKTREES_PATH`: `42-run-2`. */
export function folderName(issue: number, run: number): string {
  return `${issue}-run-${run}`;
}

/**
 * WGW16: accents dropped (Unicode decomposition), lowercase letters and digits kept, every run of anything else one
 * hyphen, none at either end, cut at the last hyphen before 40 characters (or at 40).
 */
export function slugOf(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (slug.length <= SLUG_MAX) return slug;
  const head = slug.slice(0, SLUG_MAX);
  if (slug[SLUG_MAX] === '-') return head;
  const cut = head.lastIndexOf('-');
  return cut > 0 ? head.slice(0, cut) : head;
}

/** WG9: `agent/42-run-2-split-a-bill-evenly`; `agent/42-run-2` when the title leaves no slug. */
export function branchName(issue: number, run: number, title: string): string {
  const slug = slugOf(title);
  return `agent/${folderName(issue, run)}${slug ? `-${slug}` : ''}`;
}

/** WGW16: git's own check before the name is used (a slug can't fail it; a bug can). */
export async function checkBranchName(
  git: GitRunner,
  name: string,
): Promise<void> {
  try {
    await git.run('none', ['check-ref-format', '--branch', name]);
  } catch (error) {
    if (error instanceof GitError && error.exitCode === 1)
      throw new Error(`git refuses the branch name ${name}`, { cause: error });
    throw error;
  }
}
