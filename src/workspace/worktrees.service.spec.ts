import { describe, expect, it } from 'vitest';
import {
  hasChanges,
  parseStatus,
  parseWorktreeList,
} from './worktrees.service.js';

describe('parseStatus (WG3: Changed and New)', () => {
  it('splits tracked changes from new files, skipping a rename’s original path', () => {
    const output = [
      ' M src/split.ts',
      'D  old.ts',
      'R  new-name.ts',
      'old-name.ts',
      '?? scratch.txt',
      '?? dir/inner file.txt',
      '',
    ].join('\0');
    expect(parseStatus(output)).toEqual({
      changed: ['src/split.ts', 'old.ts', 'new-name.ts'],
      added: ['scratch.txt', 'dir/inner file.txt'],
    });
  });

  it('is empty for a clean worktree', () => {
    const changes = parseStatus('');
    expect(changes).toEqual({ changed: [], added: [] });
    expect(hasChanges(changes)).toBe(false);
  });
});

describe('parseWorktreeList', () => {
  it('reads each worktree’s path and whether git marks it prunable', () => {
    const output = [
      'worktree /Users/you/Projects/sdd-agent-sandbox',
      'HEAD 1a2b3c',
      'branch refs/heads/wip',
      '',
      'worktree /Users/you/Projects/sdd-agent-worktrees/42-run-2',
      'HEAD 4d5e6f',
      'detached',
      '',
      'worktree /Volumes/usb/yours',
      'HEAD 7a8b9c',
      'detached',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\n');
    expect(parseWorktreeList(output)).toEqual([
      { path: '/Users/you/Projects/sdd-agent-sandbox', prunable: false },
      {
        path: '/Users/you/Projects/sdd-agent-worktrees/42-run-2',
        prunable: false,
      },
      { path: '/Volumes/usb/yours', prunable: true },
    ]);
  });
});
