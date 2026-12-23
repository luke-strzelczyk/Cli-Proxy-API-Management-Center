/**
 * letsgobold: e-mail addresses are never shown in full — the screen gets shared and recorded.
 * `claude-jan.kowalski@firma.example.pl.json` → `claude-j•••@f•••.pl.json`: first letter of the
 * local part, first letter of the domain, the last label(s) kept so the file is still
 * recognisable. Display only; search, cache keys and API calls use real names.
 *
 * Percent-encoded addresses are masked too: request logs quote credential names in the query
 * string (`?name=claude-…-jan%40firma.pl.json`), once or twice encoded (`%40`, `%2540`).
 */
const PROVIDER_PREFIX =
  /^(?:claude|codex|gemini-cli|gemini|antigravity|aistudio|vertex|kimi|xai|grok|devin|muse|meta|qwen|iflow)-(?:[0-9a-f]{8}-)?/i;

/** `@`, `%40`, `%2540`… The cheap test that keeps ordinary text off the full pattern. */
const AT = '(?:@|%(?:25)*40)';
/** `+ - . _` may be encoded inside the local part; any other escape is a delimiter. */
const LOCAL = '(?:[A-Za-z0-9._+-]|%(?:25)*(?:2B|2D|2E|5F)|%(?![0-9A-Fa-f]{2}))';
const DOT = '(?:\\.|%(?:25)*2E)';
/** The last label starts with a letter (`react@18.3.1` is a version), or the host is an IPv4. */
const HOST = `(?:\\d{1,3}(?:\\.\\d{1,3}){3}(?![\\w.-]*[A-Za-z])|[A-Za-z0-9-]+(?:${DOT}[A-Za-z0-9-]+)*${DOT}[A-Za-z][A-Za-z0-9-]*)`;

const HAS_AT = new RegExp(AT);
// The first branch consumes percent escapes whole, so an address never starts inside one
// (`%3Ajan%40…` must not be read as the local part `3Ajan`).
const ADDRESS = new RegExp(`%(?!(?:25)*40)[0-9A-F]{2}|(${LOCAL}{1,200})(${AT})(${HOST})`, 'gi');

const maskAddress = (all: string, local?: string, at?: string, host?: string): string => {
  if (!local || !at || !host) return all;
  const prefix = local.match(PROVIDER_PREFIX)?.[0] ?? '';
  const user = local.slice(prefix.length);
  const labels = host.split(/\.|%(?:25)*2E/i);
  const keep = labels[labels.length - 1].toLowerCase() === 'json' ? 2 : 1;
  const tail = labels.slice(1).slice(-keep).join('.');
  return `${user ? prefix : ''}${(user || local)[0]}•••${at}${host[0]}•••.${tail}`;
};

export function maskEmails(text: string): string {
  if (!text || !HAS_AT.test(text)) return text;
  return text.replace(ADDRESS, maskAddress);
}
