import { describe, expect, it } from 'vitest';
import {
  addedLines,
  formatDuration,
  secretRefusal,
} from './workspace.service.js';

describe('formatDuration (spec "Logging")', () => {
  it.each([
    [800, '0.8 s'],
    [9_949, '9.9 s'],
    [23_000, '23 s'],
    [59_400, '59 s'],
    [843_000, '14 min 3 s'],
    [3_600_000, '60 min 0 s'],
  ])('%i ms → %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });
});

describe('addedLines (WGW7: what the push scans)', () => {
  it('keeps only added lines inside hunks, never a +++ header', () => {
    const diff = [
      'diff --git a/src/x.ts b/src/x.ts',
      'index 1111111..2222222 100644',
      '--- a/src/x.ts',
      '+++ b/src/x.ts',
      '@@ -1 +1,2 @@',
      '-old line',
      '+new line',
      '+++counter;',
      'diff --git a/notes.md b/notes.md',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/notes.md',
      '@@ -0,0 +1 @@',
      '+one more',
    ].join('\n');
    expect(addedLines(diff)).toBe('new line\n++counter;\none more');
  });
});

describe('secretRefusal (WGW7)', () => {
  it('names the kinds found, never a value', () => {
    const message = secretRefusal([
      'github-token',
      "the env file's SANDBOX_TEST_SECRET",
    ]);
    expect(message).toBe(
      "the change holds what looks like a secret (github-token, the env file's SANDBOX_TEST_SECRET), so the bot didn't push it",
    );
    expect(message).not.toMatch(/ghp_|spec8-check/);
  });
});
