/**
 * A web address (`http://…`, `https://…`) or an e-mail address (`mailto:…`): the only links of
 * a reply the app opens. Murphy's text comes from a model, so anything else (`javascript:`,
 * `intent:`, `file:`, the app's own `murphy:` links, relative paths…) stays plain text.
 */
const OPENABLE = /^(?:https?:\/\/|mailto:)[^\s\p{Cc}]+$/iu;

/**
 * The link to open, without surrounding spaces and with its scheme in lower case (`HTTPS://…`
 * becomes `https://…`, which every browser accepts), or `null` when it must not be opened.
 */
export function openableUrl(href: string): string | null {
  const url = href.trim();
  if (!OPENABLE.test(url)) return null;
  const colon = url.indexOf(':');
  return url.slice(0, colon).toLowerCase() + url.slice(colon);
}
