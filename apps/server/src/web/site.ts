import { isIP } from 'node:net';
import { domainToUnicode } from 'node:url';

import { getDomain } from 'tldts';

/** A leading `www.`, dropped only when a name with a dot remains after it. */
const WWW = /^www\.(?=[^.]+\.)/;

/** Whether a host name, as the URL parser writes them (IPv6 in brackets), is an IP address. */
function isIpHost(host: string): boolean {
  return isIP(host.replace(/^\[|\]$/g, '')) !== 0;
}

/**
 * The registrable domain of a host name: the public suffix (`fr`, `co.uk`, and the private ones of
 * hosting services, `github.io`) and the one label before it. `null` for a name that is itself a
 * public suffix, or has no label before one.
 */
function registrableDomain(host: string): string | null {
  return getDomain(host, { allowPrivateDomains: true });
}

/**
 * Whether a page read at `host` (the reader's `Page.site`, as the URL parser writes host names)
 * belongs to the site of `url`, the address asked for: the same host, or another host of the same
 * registrable domain, after the Public Suffix List (`www.exemple.fr`, `m.exemple.fr` and
 * `fr.exemple.fr` are one site). Under a public suffix, private ones included, each name is a site
 * of its own: `www.github.io` and `evil.github.io` are two authors, `bbc.co.uk` and `itv.co.uk`
 * two companies. IP addresses are compared exactly.
 */
export function sameSite(url: string, host: string): boolean {
  const asked = URL.parse(url)?.hostname ?? '';
  if (asked === '' || host === '') return false;
  if (asked === host) return true;
  if (isIpHost(asked) || isIpHost(host)) return false;
  const domain = registrableDomain(asked);
  return domain !== null && domain === registrableDomain(host);
}

/** The scripts a host name may be written in (Unicode `Script_Extensions`), by their code. */
const SCRIPTS: readonly (readonly [string, RegExp])[] = [
  ['Latn', /\p{scx=Latin}/u],
  ['Grek', /\p{scx=Greek}/u],
  ['Cyrl', /\p{scx=Cyrillic}/u],
  ['Armn', /\p{scx=Armenian}/u],
  ['Geor', /\p{scx=Georgian}/u],
  ['Hebr', /\p{scx=Hebrew}/u],
  ['Arab', /\p{scx=Arabic}/u],
  ['Syrc', /\p{scx=Syriac}/u],
  ['Thaa', /\p{scx=Thaana}/u],
  ['Deva', /\p{scx=Devanagari}/u],
  ['Beng', /\p{scx=Bengali}/u],
  ['Guru', /\p{scx=Gurmukhi}/u],
  ['Gujr', /\p{scx=Gujarati}/u],
  ['Orya', /\p{scx=Oriya}/u],
  ['Taml', /\p{scx=Tamil}/u],
  ['Telu', /\p{scx=Telugu}/u],
  ['Knda', /\p{scx=Kannada}/u],
  ['Mlym', /\p{scx=Malayalam}/u],
  ['Sinh', /\p{scx=Sinhala}/u],
  ['Thai', /\p{scx=Thai}/u],
  ['Laoo', /\p{scx=Lao}/u],
  ['Tibt', /\p{scx=Tibetan}/u],
  ['Mymr', /\p{scx=Myanmar}/u],
  ['Khmr', /\p{scx=Khmer}/u],
  ['Mong', /\p{scx=Mongolian}/u],
  ['Ethi', /\p{scx=Ethiopic}/u],
  ['Hang', /\p{scx=Hangul}/u],
  ['Hira', /\p{scx=Hiragana}/u],
  ['Kana', /\p{scx=Katakana}/u],
  ['Bopo', /\p{scx=Bopomofo}/u],
  ['Hani', /\p{scx=Han}/u],
];

/**
 * The writings of East Asia, which mix several scripts (UTS #39): Japanese (`Jpan`), Korean
 * (`Kore`) and Chinese with Bopomofo (`Hanb`). A script that belongs to one counts as it too.
 */
const WRITINGS: Readonly<Record<string, readonly string[]>> = {
  Hani: ['Jpan', 'Kore', 'Hanb'],
  Hira: ['Jpan'],
  Kana: ['Jpan'],
  Hang: ['Kore'],
  Bopo: ['Hanb'],
};

/** The writings Latin may go with in one name. */
const EAST_ASIAN_WRITINGS = ['Jpan', 'Kore', 'Hanb'];

/** Only ASCII: no script to compare. */
const ASCII = /^\p{ASCII}*$/u;
/** What a host name holds besides letters of a script: ASCII digits, hyphens, dots. */
const NEUTRAL = /^[0-9.-]$/;
/** Combining marks: they belong to the letter before them. */
const MARK = /^\p{M}$/u;
/** A letter or a digit: anything else outside ASCII (a symbol, a fraction slash…) misleads. */
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;
/** A Latin letter outside ASCII that reads as what it is: an ASCII letter with accents. */
const ACCENTED_ASCII = /^[a-z]\p{M}+$/u;
/**
 * The Latin letters of European languages that are no ASCII letter with accents: sharp s, ae,
 * o with a stroke, oe, eth, thorn, l with a stroke, d with a stroke, h with a stroke, eng. Lower
 * case only: the URL parser writes host names in lower case.
 */
const EUROPEAN_LETTERS = new Set([
  '\u00df',
  '\u00e6',
  '\u00f8',
  '\u0153',
  '\u00f0',
  '\u00fe',
  '\u0142',
  '\u0111',
  '\u0127',
  '\u014b',
]);

/**
 * Whether a Latin character outside ASCII may stand in a name: an ASCII letter with accents
 * (its canonical decomposition, as `é`, `ç`, `ñ`), or a letter of a European language. Any
 * other Latin letter may imitate an ASCII one without leaving Latin (a script g, a dotless i).
 */
function isPlainLatin(char: string): boolean {
  return EUROPEAN_LETTERS.has(char) || ACCENTED_ASCII.test(char.normalize('NFD'));
}

/** The scripts of one character, writings included; empty for a script the server does not know. */
function scriptsOf(char: string): Set<string> {
  const scripts = new Set<string>();
  for (const [code, pattern] of SCRIPTS) {
    if (!pattern.test(char)) continue;
    scripts.add(code);
    for (const writing of WRITINGS[code] ?? []) scripts.add(writing);
  }
  return scripts;
}

function intersect(sets: readonly Set<string>[]): Set<string> {
  const [first = new Set<string>(), ...others] = sets;
  return new Set([...first].filter((script) => others.every((set) => set.has(script))));
}

/**
 * Whether a host name in Unicode reads in one script, or in Latin with one writing of East Asia:
 * the « highly restrictive » profile of UTS #39, which Chrome follows. The whole name is read,
 * its labels together: a Cyrillic name under `.com` mixes Cyrillic and Latin too. To be safe, the
 * name counts as mixed with a character that is neither a letter nor a digit, a script the server
 * does not know, or a Latin letter that is neither an ASCII letter with accents nor a letter of a
 * European language.
 */
function isSingleWriting(name: string): boolean {
  const letters: Set<string>[] = [];
  for (const char of name) {
    if (NEUTRAL.test(char) || MARK.test(char)) continue;
    if (!ASCII.test(char) && !LETTER_OR_DIGIT.test(char)) return false;
    const scripts = scriptsOf(char);
    if (scripts.size === 0) return false;
    if (scripts.has('Latn') && !ASCII.test(char) && !isPlainLatin(char)) return false;
    letters.push(scripts);
  }
  if (intersect(letters).size > 0) return true;
  const writing = intersect(letters.filter((scripts) => !scripts.has('Latn')));
  return EAST_ASIAN_WRITINGS.some((code) => writing.has(code));
}

/**
 * The site of an address as the owner reads it, in the bubbles and the sources: the host name in
 * Unicode, without brackets for IPv6 and without a leading `www.`. A name whose Unicode form
 * mixes scripts, which could imitate a known site (`apple.com` written with a Cyrillic a), is kept
 * in punycode (`xn--pple-43d.com`), as Chrome shows it and as the browser will. Display only: an
 * address is always compared and opened from its URL, never from this. Empty for a text that is
 * not an address.
 */
export function readableSite(url: string): string {
  const hostname = URL.parse(url)?.hostname ?? '';
  if (hostname.startsWith('[')) return hostname.slice(1, -1);
  // A hostname the URL parser produced is already lowercased and valid: this never fails on it.
  const unicode = domainToUnicode(hostname) || hostname;
  const shown = ASCII.test(unicode) || isSingleWriting(unicode) ? unicode : hostname;
  return shown.replace(WWW, '');
}
