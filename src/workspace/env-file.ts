// Spec 8 (WG6): the target repo's local env file, made by hand outside every repo. Copied into each new worktree,
// never committed (the bot's ignore line, and the commit check), its values blanked in every output the bot keeps.
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';
import { MIN_OWN_SECRET_LENGTH } from '../secret-scan/secret-patterns.js';

export interface EnvValue {
  name: string;
  value: string;
}

/** The file's values, read with Node's own parser (`util.parseEnv`). */
export async function readEnvFile(path: string): Promise<EnvValue[]> {
  const parsed = parseEnv(await readFile(path, 'utf8'));
  return Object.entries(parsed).flatMap(([name, value]) =>
    value === undefined ? [] : [{ name, value }],
  );
}

/**
 * WG6: every value of 8 characters or more becomes `[REDACTED: env NAME]`, at every occurrence. One pass, the
 * longest value first, so a value inside a longer one, or inside a placeholder, is never replaced on its own.
 */
export function blankEnvValues(
  text: string,
  values: readonly EnvValue[],
): string {
  const names = new Map<string, string>();
  for (const { name, value } of values) {
    if (value.length >= MIN_OWN_SECRET_LENGTH && !names.has(value))
      names.set(value, name);
  }
  if (names.size === 0) return text;
  const pattern = new RegExp(
    [...names.keys()]
      .sort((a, b) => b.length - a.length)
      .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('|'),
    'g',
  );
  return text.replace(
    pattern,
    (value) => `[REDACTED: env ${names.get(value)}]`,
  );
}

/** WP20: the bot's ignore file's one line, anchored at the worktree's root. */
export function ignoreLine(envFileName: string): string {
  return `/${envFileName}`;
}

/** WP20: the bot's ignore file, written at startup; it names the env file even when none is configured. */
export async function writeIgnoreFile(
  path: string,
  envFileName: string,
): Promise<void> {
  await writeFile(path, `${ignoreLine(envFileName)}\n`);
}

/** WP29: the copy at `<worktree>/<name>`, its folders made when nested; readable by the account only (0600). */
export async function copyEnvFile(
  source: string,
  worktree: string,
  envFileName: string,
): Promise<void> {
  const target = join(worktree, envFileName);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, await readFile(source), { mode: 0o600 });
  await chmod(target, 0o600);
}
