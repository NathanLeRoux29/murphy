/**
 * A web address (`http://…`, `https://…`) or an e-mail address (`mailto:…`): the only links of
 * a reply the app opens. Murphy's text comes from a model, so anything else (`javascript:`,
 * `intent:`, `file:`, the app's own `murphy:` links, relative paths…) stays plain text.
 */
const OPENABLE = /^(?:https?:\/\/|mailto:)[^\s\p{Cc}]+$/iu;

/** The link to open, without surrounding spaces, or `null` when it must not be opened. */
export function openableUrl(href: string): string | null {
  const url = href.trim();
  return OPENABLE.test(url) ? url : null;
}
