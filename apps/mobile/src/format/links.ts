import { Alert, Linking } from 'react-native';

import { isPublicWebAddress, webHref } from './addresses';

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

/** How much of a local address the warning shows, in characters. */
const SHOWN_ADDRESS_LENGTH = 80;

function shownAddress(url: string): string {
  return url.length > SHOWN_ADDRESS_LENGTH ? `${url.slice(0, SHOWN_ADDRESS_LENGTH)}…` : url;
}

function open(url: string): void {
  // Nothing to report if no app opens it: the link simply does nothing.
  Linking.openURL(url).catch(() => undefined);
}

/**
 * Opens a web address (`http`, `https`) as the URL parser writes it, the very value checked. One
 * that is not public (the phone, the home network) opens only once the owner confirms: a source
 * Murphy did not read never went through the server's check, and a link in a reply was written by
 * a model.
 */
function openWeb(href: string): void {
  const url = openableUrl(href);
  const checked = url === null ? null : webHref(url);
  if (checked === null) return;
  if (isPublicWebAddress(checked)) {
    open(checked);
    return;
  }
  Alert.alert(
    'Adresse locale',
    `Ce lien mène à ${shownAddress(checked)}, une adresse de l’appareil ou du réseau local, pas un site public.`,
    [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Ouvrir quand même',
        onPress: () => {
          open(checked);
        },
      },
    ],
  );
}

/** Opens a source: a web page only (`http`, `https`), never an e-mail address or anything else. */
export function openWebLink(href: string): void {
  openWeb(href);
}

/**
 * Opens a link of a reply: an e-mail address (`mailto:`), or a web address as `openWebLink`
 * opens it. Nothing else that `openableUrl` refuses.
 */
export function openLink(href: string): void {
  const url = openableUrl(href);
  if (url?.startsWith('mailto:') === true) {
    open(url);
    return;
  }
  openWeb(href);
}
