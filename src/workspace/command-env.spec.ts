import { describe, expect, it } from 'vitest';
import { commandEnv, gitEnv, identityEnv, tokenEnv } from './command-env.js';

// The bot's process environment: its own secrets beside what a command may keep (WGW8).
const BOT_ENV = {
  PATH: '/usr/bin:/bin',
  HOME: '/Users/you',
  USER: 'you',
  LANG: 'en_US.UTF-8',
  TMPDIR: '/var/folders/x/T/',
  SSH_AUTH_SOCK: '/private/tmp/agent.sock',
  GOOGLE_API_KEY: 'canary-google-key',
  DATABASE_URL: 'postgresql://canary@localhost/db',
  GITHUB_APP_PRIVATE_KEY_PATH: '/Users/you/.config/canary.pem',
  NODE_OPTIONS: '--canary',
  GIT_DIR: '/canary/.git',
  GIT_CONFIG_PARAMETERS: "'core.hookspath'='canary'",
};

describe('commandEnv (the setup command, WGW8)', () => {
  it("keeps only the allowlist, the developer's SSH agent included, and adds the fixed values", () => {
    expect(commandEnv(BOT_ENV)).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/you',
      USER: 'you',
      LANG: 'en_US.UTF-8',
      TMPDIR: '/var/folders/x/T/',
      SSH_AUTH_SOCK: '/private/tmp/agent.sock',
      CI: 'true',
      NO_COLOR: '1',
      TERM: 'dumb',
    });
  });

  it('keeps LC_ALL when set, and leaves out what is unset', () => {
    expect(commandEnv({ PATH: '/bin', LC_ALL: 'C' })).toEqual({
      PATH: '/bin',
      LC_ALL: 'C',
      CI: 'true',
      NO_COLOR: '1',
      TERM: 'dumb',
    });
  });
});

describe('gitEnv (the bot’s own git, WGW5, WGW8)', () => {
  it('is the same without the SSH agent, plus the isolation from the developer’s git', () => {
    expect(gitEnv(BOT_ENV)).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/you',
      USER: 'you',
      LANG: 'en_US.UTF-8',
      TMPDIR: '/var/folders/x/T/',
      CI: 'true',
      NO_COLOR: '1',
      TERM: 'dumb',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    });
  });

  it('speaks English whatever the developer’s language (2026-11-30: the refusal texts are English); the setup command keeps it', () => {
    const spanish = {
      PATH: '/bin',
      LANG: 'es_ES.UTF-8',
      LC_ALL: 'es_ES.UTF-8',
    };

    expect(gitEnv(spanish)).toMatchObject({
      LANG: 'es_ES.UTF-8',
      LC_ALL: 'C',
    });
    expect(commandEnv(spanish)).toMatchObject({
      LANG: 'es_ES.UTF-8',
      LC_ALL: 'es_ES.UTF-8',
    });
  });

  it('never holds a value of the bot’s own environment beyond the allowlist', () => {
    const values = Object.values(gitEnv(BOT_ENV)).join('\n');
    expect(values).not.toContain('canary');
  });
});

describe('tokenEnv (WGW6)', () => {
  it('puts the token in the extraheader as basic x-access-token, through GIT_CONFIG_COUNT', () => {
    const env = tokenEnv('ghs_example');
    expect(env).toEqual({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from('x-access-token:ghs_example').toString('base64')}`,
    });
  });
});

describe('identityEnv', () => {
  it('sets author and committer alike', () => {
    expect(
      identityEnv({
        name: 'app[bot]',
        email: '1+app[bot]@users.noreply.github.com',
      }),
    ).toEqual({
      GIT_AUTHOR_NAME: 'app[bot]',
      GIT_AUTHOR_EMAIL: '1+app[bot]@users.noreply.github.com',
      GIT_COMMITTER_NAME: 'app[bot]',
      GIT_COMMITTER_EMAIL: '1+app[bot]@users.noreply.github.com',
    });
  });
});
