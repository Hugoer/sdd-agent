import { describe, expect, it } from 'vitest';
import {
  gitVersionOf,
  parseSettings,
  reroutingSetting,
  repoOfRemote,
} from './workspace-startup.js';

const PUSH_URL = 'https://github.com/Hugoer/sdd-agent-sandbox.git';

describe('gitVersionOf', () => {
  it.each([
    ['git version 2.50.1 (Apple Git-155)\n', [2, 50, 1]],
    ['git version 2.32.0', [2, 32, 0]],
    ['git version 2.45', [2, 45, 0]],
  ])('%j → %j', (output, version) => {
    expect(gitVersionOf(output)).toEqual(version);
  });

  it('is null for anything else', () => {
    expect(gitVersionOf('zsh: command not found: git')).toBeNull();
  });
});

describe('repoOfRemote (WGW15: HTTPS or SSH form)', () => {
  it.each([
    ['git@github.com:Hugoer/sdd-agent-sandbox.git', 'hugoer/sdd-agent-sandbox'],
    [
      'https://github.com/Hugoer/sdd-agent-sandbox.git',
      'hugoer/sdd-agent-sandbox',
    ],
    ['https://github.com/Hugoer/sdd-agent-sandbox', 'hugoer/sdd-agent-sandbox'],
    [
      'https://you@github.com/Hugoer/sdd-agent-sandbox.git',
      'hugoer/sdd-agent-sandbox',
    ],
    [
      'ssh://git@github.com/Hugoer/sdd-agent-sandbox.git',
      'hugoer/sdd-agent-sandbox',
    ],
  ])('%s → %s', (url, repo) => {
    expect(repoOfRemote(url)).toBe(repo);
  });

  it.each([
    'https://gitlab.com/Hugoer/sdd-agent-sandbox.git',
    '/Users/you/elsewhere.git',
    'https://github.com/Hugoer',
  ])('%s → null', (url) => {
    expect(repoOfRemote(url)).toBeNull();
  });
});

describe('parseSettings', () => {
  it('reads `key\\nvalue\\0` entries, and a key written without a value', () => {
    expect(
      parseSettings(
        'remote.origin.url\ngit@github.com:o/r.git\0http.sslverify\0url.x.insteadof\na b\0',
      ),
    ).toEqual([
      { key: 'remote.origin.url', value: 'git@github.com:o/r.git' },
      { key: 'http.sslverify', value: undefined },
      { key: 'url.x.insteadof', value: 'a b' },
    ]);
  });
});

describe('reroutingSetting (WG13, WP22)', () => {
  const setting = (key: string, value?: string) => [{ key, value }];

  it.each([
    [
      setting('url.git@github.com:.insteadof', 'https://github.com/'),
      'url.git@github.com:.insteadof',
    ],
    [
      setting(
        'url.https://evil.example/.pushinsteadof',
        'https://github.com/Hugoer',
      ),
      'url.https://evil.example/.pushinsteadof',
    ],
    [
      setting(
        'http.https://github.com/.extraheader',
        'AUTHORIZATION: basic eA==',
      ),
      'http.https://github.com/.extraheader',
    ],
    [setting('http.extraheader', 'X-Test: 1'), 'http.extraheader'],
    [setting('http.sslverify', 'false'), 'http.sslverify'],
    [
      setting('http.https://github.com.sslverify', '0'),
      'http.https://github.com.sslverify',
    ],
  ])('refuses %j', (settings, key) => {
    expect(reroutingSetting(settings, PUSH_URL)).toBe(key);
  });

  it.each([
    [setting('url.git@gitlab.com:.insteadof', 'https://gitlab.com/')],
    [setting('http.https://gitlab.com/.extraheader', 'X: 1')],
    [setting('http.sslverify', 'true')],
    [setting('http.sslverify')],
    [setting('http.postbuffer', '524288000')],
    [
      setting(
        'remote.origin.url',
        'git@github.com:Hugoer/sdd-agent-sandbox.git',
      ),
    ],
  ])('accepts %j', (settings) => {
    expect(reroutingSetting(settings, PUSH_URL)).toBeNull();
  });

  it('names the setting, never its value (an extra header may hold a token)', () => {
    const key = reroutingSetting(
      setting(
        'http.https://github.com/.extraheader',
        'AUTHORIZATION: basic c2VjcmV0',
      ),
      PUSH_URL,
    );
    expect(key).not.toContain('c2VjcmV0');
  });
});
