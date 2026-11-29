import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  blankEnvValues,
  copyEnvFile,
  ignoreLine,
  readEnvFile,
} from './env-file.js';

const dir = mkdtempSync(join(tmpdir(), 'env-file-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('readEnvFile (WG6)', () => {
  it("reads names and values with Node's parser: quotes, comments, export", async () => {
    const path = join(dir, 'sandbox.env');
    writeFileSync(
      path,
      [
        '# test values only',
        'SANDBOX_TEST_SECRET=spec8-check-0001',
        'QUOTED="a quoted value"',
        "export EXPORTED='exported-value'",
        'EMPTY=',
        '',
      ].join('\n'),
    );
    const values = await readEnvFile(path);
    expect(values).toHaveLength(4);
    expect(values).toEqual(
      expect.arrayContaining([
        { name: 'SANDBOX_TEST_SECRET', value: 'spec8-check-0001' },
        { name: 'QUOTED', value: 'a quoted value' },
        { name: 'EXPORTED', value: 'exported-value' },
        { name: 'EMPTY', value: '' },
      ]),
    );
  });
});

describe('blankEnvValues (WG6)', () => {
  it('blanks a value of 8 characters or more at every occurrence', () => {
    expect(
      blankEnvValues('a=spec8-check-0001 b=spec8-check-0001', [
        { name: 'SANDBOX_TEST_SECRET', value: 'spec8-check-0001' },
      ]),
    ).toBe(
      'a=[REDACTED: env SANDBOX_TEST_SECRET] b=[REDACTED: env SANDBOX_TEST_SECRET]',
    );
  });

  it('keeps a value of 7 characters: it would match ordinary words', () => {
    expect(
      blankEnvValues('port 1234567 and 12345678', [
        { name: 'SEVEN', value: '1234567' },
        { name: 'EIGHT', value: '12345678' },
      ]),
    ).toBe('port 1234567 and [REDACTED: env EIGHT]');
  });

  it('blanks the longest value first, so a value inside a longer one never shows', () => {
    expect(
      blankEnvValues('url=https://user:hunter2-secret@db and hunter2-secret', [
        { name: 'PASSWORD', value: 'hunter2-secret' },
        { name: 'DB_URL', value: 'https://user:hunter2-secret@db' },
      ]),
    ).toBe('url=[REDACTED: env DB_URL] and [REDACTED: env PASSWORD]');
  });

  it('never replaces inside a placeholder it wrote, and reads values literally', () => {
    expect(
      blankEnvValues('REDACTED and a.b*c+d?e', [
        { name: 'LONG', value: 'REDACTED and' },
        { name: 'WORD', value: 'REDACTED' },
        { name: 'REGEX', value: 'a.b*c+d?e' },
      ]),
    ).toBe('[REDACTED: env LONG] [REDACTED: env REGEX]');
  });

  it('changes nothing without values', () => {
    expect(blankEnvValues('text', [])).toBe('text');
  });
});

describe('ignoreLine (WP20)', () => {
  it('is anchored at the worktree root', () => {
    expect(ignoreLine('.env')).toBe('/.env');
    expect(ignoreLine('apps/web/.env.local')).toBe('/apps/web/.env.local');
  });
});

describe('copyEnvFile (WP29)', () => {
  it('copies into the worktree, makes nested folders, and leaves the copy readable by the account only', async () => {
    const source = join(dir, 'source.env');
    writeFileSync(source, 'SANDBOX_TEST_SECRET=spec8-check-0001\n', {
      mode: 0o644,
    });
    const worktree = mkdtempSync(join(dir, 'wt-'));
    await copyEnvFile(source, worktree, 'apps/web/.env.local');
    const copy = join(worktree, 'apps/web/.env.local');
    expect(readFileSync(copy, 'utf8')).toBe(
      'SANDBOX_TEST_SECRET=spec8-check-0001\n',
    );
    expect(statSync(copy).mode & 0o777).toBe(0o600);
  });
});
