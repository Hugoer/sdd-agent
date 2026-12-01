// Spec 8 (WGW8): every command the bot starts gets a minimal environment, built key by key from the bot's own.
// Never a copy of it: the bot's environment holds its `.env` (the Google key, the database, the App key's path).

/** WGW8: what a command keeps from the bot's environment, when set. */
const KEPT = ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR'] as const;

/** What every command gets on top: no colours, no prompt, no fancy terminal output. */
const FIXED = { CI: 'true', NO_COLOR: '1', TERM: 'dumb' } as const;

/** WGW5: the bot's git sees no global or system git settings and never prompts. */
const GIT_ISOLATION = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
} as const;

/**
 * 2026-11-30 (WGW8): the bot's git always speaks English, whatever the developer's language: its refusal texts
 * (`couldn't find remote ref`, `[rejected]`, WGW26) are matched in English, and a translated git (Homebrew's, Linux's)
 * would turn a refusal into a retried "network" failure. The setup command keeps the developer's language.
 */
const GIT_ENGLISH = { LC_ALL: 'C' } as const;

type Source = Readonly<Record<string, string | undefined>>;

function kept(
  source: Source,
  names: readonly string[],
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of names) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  return env;
}

/**
 * The setup command's environment (and spec 9's commands'): the developer's own account, as in their terminal
 * (WG13: their SSH agent too), and nothing else of the bot's process.
 */
export function commandEnv(
  source: Source = process.env, // not configuration: the child's environment (WGW8)
): Record<string, string> {
  return { ...kept(source, [...KEPT, 'SSH_AUTH_SOCK']), ...FIXED };
}

/** The bot's own git commands' environment: the same without the SSH agent, isolated from the developer's git. */
export function gitEnv(
  source: Source = process.env, // not configuration: the child's environment (WGW8)
): Record<string, string> {
  return { ...kept(source, KEPT), ...FIXED, ...GIT_ISOLATION, ...GIT_ENGLISH };
}

/** WGW6: the token as GitHub's `x-access-token` header, in the one command's environment, never an argument. */
export function tokenEnv(token: string): Record<string, string> {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

/** The bot's identity, per command (only on `commit`). */
export function identityEnv(identity: {
  name: string;
  email: string;
}): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}
