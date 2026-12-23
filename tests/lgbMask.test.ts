import { describe, expect, test } from 'bun:test';
import { maskEmails } from '@/utils/lgbMask';

/** Same detector as the screenshot audit: no address may survive in either spelling. */
const LEAK = /\b[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/i;

describe('maskEmails', () => {
  test.each([
    ['jan.kowalski@firma.example', 'j•••@f•••.example'],
    ['jan+tag@mail.firma.co.example', 'j•••@m•••.example'],
    ['claude-jan@firma.example.json', 'claude-j•••@f•••.example.json'],
    ['claude-6759f9d4-jan@firma.example.json', 'claude-6759f9d4-j•••@f•••.example.json'],
    [
      'codex-88e0cd18-jan@firma.example-prolite.json',
      'codex-88e0cd18-j•••@f•••.example-prolite.json',
    ],
    [
      'Refreshed jan@firma.example and ola@inna.example.',
      'Refreshed j•••@f•••.example and o•••@i•••.example.',
    ],
  ])('literal: %s', (input, expected) => {
    expect(maskEmails(input)).toBe(expected);
    expect(maskEmails(input)).not.toMatch(LEAK);
  });

  test.each([
    [
      'GET "/v8/management/credentials/models?name=claude-6759f9d4-jan%40firma.example.json"',
      'GET "/v8/management/credentials/models?name=claude-6759f9d4-j•••%40f•••.example.json"',
    ],
    ['?name=jan%2Btag%40firma.example&auth_index=3', '?name=j•••%40f•••.example&auth_index=3'],
    ['?q=%22jan%40firma.example%22', '?q=%22j•••%40f•••.example%22'],
    ['?state=user%3Ajan%40firma.example', '?state=user%3Aj•••%40f•••.example'],
    ['?next=%2Fa%3Fname%3Djan%2540firma.example', '?next=%2Fa%3Fname%3Dj•••%2540f•••.example'],
    ['?a=jan%40firma%2Eexample', '?a=j•••%40f•••.example'],
  ])('percent-encoded: %s', (input, expected) => {
    expect(maskEmails(input)).toBe(expected);
    expect(maskEmails(input)).not.toMatch(LEAK);
  });

  test('masks both spellings in one line', () => {
    const masked = maskEmails('jan@firma.example -> /x?name=jan%40firma.example');
    expect(masked).toBe('j•••@f•••.example -> /x?name=j•••%40f•••.example');
  });

  test('hides the password in a proxy URL with an IPv4 host', () => {
    expect(maskEmails('socks5://user:pass@127.0.0.1:1080')).toBe('socks5://user:p•••@1•••.1:1080');
  });

  test.each([
    '',
    'plain text, 40% used, 100%40 done',
    'react@18.3.1',
    '@types/node and %40types%2Fnode',
    'path?x=%2540',
    'gpt-5.6-codex @ 12:41',
    'GET /v1/models?limit=40 200 1.2ms',
  ])('leaves non-address text alone: %s', (input) => {
    expect(maskEmails(input)).toBe(input);
  });

  test('is idempotent', () => {
    const once = maskEmails('claude-jan%40firma.example.json jan@firma.example');
    expect(maskEmails(once)).toBe(once);
  });

  test('stays fast on long unbroken tokens', () => {
    const line = `${'a'.repeat(50_000)} %40`;
    const started = performance.now();
    expect(maskEmails(line)).toBe(line);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
