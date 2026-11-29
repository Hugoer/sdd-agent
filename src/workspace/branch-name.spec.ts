import { describe, expect, it } from 'vitest';
import {
  branchName,
  checkBranchName,
  folderName,
  slugOf,
} from './branch-name.js';
import { GitError, type GitRunner } from './git-runner.js';

describe('folderName (WGW16)', () => {
  it('is <issue>-run-<n>', () => {
    expect(folderName(42, 2)).toBe('42-run-2');
  });
});

describe('slugOf (WG9, WGW16)', () => {
  it.each([
    ['Split a bill evenly', 'split-a-bill-evenly'],
    ['Añadir la descripción del gasto', 'anadir-la-descripcion-del-gasto'],
    ['Crème brûlée für Zoë', 'creme-brulee-fur-zoe'],
    ['Fix  --dry-run!! in seed.ts (v2)', 'fix-dry-run-in-seed-ts-v2'],
    ['a..b', 'a-b'],
    ['---Leading and trailing---', 'leading-and-trailing'],
    ['UPPER Case 42', 'upper-case-42'],
    ['🎉🚀', ''],
    ['日本語のタイトル', ''],
  ])('%j → %j', (title, slug) => {
    expect(slugOf(title)).toBe(slug);
  });

  it('cuts at the last hyphen before 40 characters', () => {
    const slug = slugOf(
      'Split a bill evenly between all the friends at dinner',
    );
    expect(slug).toBe('split-a-bill-evenly-between-all-the');
    expect(slug.length).toBeLessThanOrEqual(40);
  });

  it('keeps 40 characters when the 41st is a hyphen', () => {
    const title = `${'a'.repeat(19)} ${'b'.repeat(20)} tail`;
    expect(slugOf(title)).toBe(`${'a'.repeat(19)}-${'b'.repeat(20)}`);
  });

  it('cuts at 40 when there is no hyphen to cut at', () => {
    expect(slugOf('x'.repeat(60))).toBe('x'.repeat(40));
  });
});

describe('branchName (WG9)', () => {
  it('is agent/<issue>-run-<n>-<slug>', () => {
    expect(branchName(42, 2, 'Split a bill evenly')).toBe(
      'agent/42-run-2-split-a-bill-evenly',
    );
  });

  it('is agent/<issue>-run-<n> when the title leaves no slug', () => {
    expect(branchName(42, 2, '🎉🚀')).toBe('agent/42-run-2');
  });
});

describe('checkBranchName (WGW16)', () => {
  const runner = (run: GitRunner['run']) => ({ run }) as unknown as GitRunner;

  it('asks git check-ref-format --branch, outside any repository', async () => {
    const calls: unknown[] = [];
    await checkBranchName(
      runner((place, args) => {
        calls.push([place, args]);
        return Promise.resolve({ stdout: 'agent/42-run-2\n', stderr: '' });
      }),
      'agent/42-run-2',
    );
    expect(calls).toEqual([
      ['none', ['check-ref-format', '--branch', 'agent/42-run-2']],
    ]);
  });

  it('refuses a name git refuses', async () => {
    await expect(
      checkBranchName(
        runner(() =>
          Promise.reject(
            new GitError(['check-ref-format'], 1, 'fatal: bad name', false),
          ),
        ),
        'agent/a..b',
      ),
    ).rejects.toThrow('git refuses the branch name agent/a..b');
  });
});
