/**
 * The site of a source as the app shows it. The server sends the host name in Unicode
 * (`Source.site`): a name can then imitate a known site with letters of another script, such as
 * a Cyrillic « а » in « аpple.com » (a homograph). Like Chrome, such a name is shown in punycode,
 * the form the browser will show when it opens the source.
 */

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

/** What a host name holds besides letters of a script: ASCII digits, hyphens, dots, colons. */
const NEUTRAL = /^[0-9.:-]$/;
/** Combining marks: they belong to the letter before them. */
const MARK = /^\p{M}$/u;
/** A letter or a digit: anything else outside ASCII (a symbol, a fraction slash…) misleads. */
const LETTER_OR_DIGIT = /^[\p{L}\p{N}]$/u;

/** The scripts of one character, writings included; `null` for a character no name should hold. */
function scriptsOf(char: string): Set<string> | null {
  const scripts = new Set<string>();
  for (const [code, pattern] of SCRIPTS) {
    if (!pattern.test(char)) continue;
    scripts.add(code);
    for (const writing of WRITINGS[code] ?? []) scripts.add(writing);
  }
  return scripts.size === 0 ? null : scripts;
}

function intersect(sets: readonly Set<string>[]): Set<string> {
  const [first, ...others] = sets;
  return new Set([...(first ?? [])].filter((script) => others.every((set) => set.has(script))));
}

/**
 * Whether the name reads in one script, or in Latin with one writing of East Asia (the « highly
 * restrictive » profile of UTS #39, which Chrome follows). The whole name is read, its labels
 * together: « пример.com » mixes Cyrillic and Latin too.
 */
function isSingleWriting(site: string): boolean {
  const letters: Set<string>[] = [];
  for (const char of site) {
    if (NEUTRAL.test(char) || MARK.test(char)) continue;
    if (char > '\u007f' && !LETTER_OR_DIGIT.test(char)) return false;
    const scripts = scriptsOf(char);
    // A script the app does not know: shown in punycode, to be safe.
    if (scripts === null) return false;
    letters.push(scripts);
  }
  // An IP address has no letter.
  if (letters.length === 0 || intersect(letters).size > 0) return true;
  const others = letters.filter((scripts) => !scripts.has('Latn'));
  const writing = intersect(others);
  return ['Jpan', 'Kore', 'Hanb'].some((code) => writing.has(code));
}

// Punycode, RFC 3492, section 5 and 6.3: encoding only.
const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 0x80;
const ACE_PREFIX = 'xn--';

function adapt(delta: number, points: number, first: boolean): number {
  let scaled = first ? Math.floor(delta / DAMP) : Math.floor(delta / 2);
  scaled += Math.floor(scaled / points);
  let k = 0;
  while (scaled > ((BASE - T_MIN) * T_MAX) / 2) {
    scaled = Math.floor(scaled / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * scaled) / (scaled + SKEW));
}

/** A digit of the base 36 of punycode: `a` to `z`, then `0` to `9`. */
function digit(value: number): string {
  return String.fromCharCode(value < 26 ? 0x61 + value : 0x16 + value);
}

/** One label in punycode, `xn--` included; a label already in ASCII stays as it is. */
function encodeLabel(label: string): string {
  const points = Array.from(label, (char) => char.codePointAt(0) ?? 0);
  const basic = points.filter((point) => point < INITIAL_N);
  if (basic.length === points.length) return label;
  let output = String.fromCharCode(...basic);
  if (basic.length > 0) output += '-';
  let n = INITIAL_N;
  let delta = 0;
  let bias = INITIAL_BIAS;
  let handled = basic.length;
  while (handled < points.length) {
    const next = Math.min(...points.filter((point) => point >= n));
    delta += (next - n) * (handled + 1);
    n = next;
    for (const point of points) {
      if (point < n) delta += 1;
      if (point !== n) continue;
      let q = delta;
      for (let k = BASE; ; k += BASE) {
        const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
        if (q < t) break;
        output += digit(t + ((q - t) % (BASE - t)));
        q = Math.floor((q - t) / (BASE - t));
      }
      output += digit(q);
      bias = adapt(delta, handled + 1, handled === basic.length);
      delta = 0;
      handled += 1;
    }
    delta += 1;
    n += 1;
  }
  return ACE_PREFIX + output;
}

/**
 * The site as the app shows it: as the server sent it, or in punycode when its name mixes
 * scripts (`xn--pple-43d.com`, not « аpple.com »). Display only: a source opens from its address.
 */
export function displaySite(site: string): string {
  return isSingleWriting(site) ? site : site.split('.').map(encodeLabel).join('.');
}

/** The first character of the site as shown, in capitals: what the pill of the sources shows. */
export function siteInitial(site: string): string {
  const [first = ''] = displaySite(site);
  return first.toUpperCase();
}
