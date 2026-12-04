/**
 * What a fact must never hold: a card number, a key or a token, a long random string, a password
 * or a code. Murphy is told not to save them; this filter refuses those it can recognize, whatever
 * writes the fact (Murphy, or the owner by hand). It lowers the risk without removing it: a secret
 * written out in words still passes, and the line under the reply shows it to the owner.
 */
export type SecretKind = 'card' | 'key' | 'random' | 'password' | 'code';

/** Keys and tokens with a known prefix, read on the text as written (once NFKC normalized). */
const KEY_PATTERNS: readonly RegExp[] = [
  // OpenAI, Anthropic and the many services that copied their `sk-` keys.
  /\bsk-[A-Za-z0-9_-]{20,}/,
  // Stripe secret and restricted keys.
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  // GitHub tokens, classic and fine-grained.
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  // GitLab personal access tokens.
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  // Slack bot, user, app and refresh tokens.
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  // AWS access keys.
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  // Google API keys.
  /\bAIza[A-Za-z0-9_-]{30,}/,
  // Hugging Face tokens.
  /\bhf_[A-Za-z0-9]{30,}/,
  // npm tokens.
  /\bnpm_[A-Za-z0-9]{30,}/,
  // Tailscale auth and API keys.
  /\btskey-[A-Za-z0-9-]{16,}/,
  // A JSON web token: its header and its payload, both JSON objects in base64url.
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./,
  // The header of a private key in PEM.
  /BEGIN [A-Z ]*PRIVATE KEY/,
];

/** Whether the text holds a key or a token with a known prefix (`KEY_PATTERNS`). */
function hasKnownKey(plain: string): boolean {
  return KEY_PATTERNS.some((pattern) => pattern.test(plain));
}

/**
 * Digits in groups, as a card number is written: split by one space (a no-break one included once
 * normalized), dot, dash or slash. A longer separator (« / », « - ») ends the run: it joins two
 * numbers, never the groups of one.
 */
const DIGIT_GROUPS = /\d+(?:[ ./-]\d+)*/g;
const GROUP_SEPARATOR = /[ ./-]/;

/** A card number has groups of three digits at least: shorter ones are a phone, a time, a date. */
const CARD_MIN_GROUP = 3;

/**
 * A SIRET or SIREN number, which passes the Luhn checksum too, is named before it: a few words
 * earlier in the same sentence, without another number in between (« Son SIRET est … »).
 */
const COMPANY_NUMBER = /\bsire[nt]\b[^\d.!?]{0,40}$/i;

const CARD_MIN_DIGITS = 13;
const CARD_MAX_DIGITS = 19;

/** The Luhn checksum of card numbers. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

/**
 * Whether the text holds a card number: whole groups of three digits at least in a row, or one
 * block, 13 to 19 digits in all, passing the Luhn checksum. A phone number, a time or a date has
 * shorter groups; a number named SIRET or SIREN is a company's.
 */
function hasCardNumber(text: string): boolean {
  for (const match of text.matchAll(DIGIT_GROUPS)) {
    if (COMPANY_NUMBER.test(text.slice(0, match.index))) continue;
    const groups = match[0].split(GROUP_SEPARATOR);
    for (let first = 0; first < groups.length; first += 1) {
      let digits = '';
      for (const group of groups.slice(first)) {
        if (group.length < CARD_MIN_GROUP) break;
        digits += group;
        if (digits.length > CARD_MAX_DIGITS) break;
        if (digits.length >= CARD_MIN_DIGITS && passesLuhn(digits)) return true;
      }
    }
  }
  return false;
}

/** Letters and digits in one block, long enough to be a key. */
const LONG_RUN = /[A-Za-z0-9]{20,}/g;

/** The share of capitals among the letters of a block above which it reads as random. */
const RANDOM_CAPITALS = 0.25;

/**
 * The long random strings of the text: 20 letters and digits in a row, with a digit, or with
 * capitals and small letters mixed like base64. A long word has no digit; a long number, even with
 * a letter, is no key; dashes, dots and slashes split addresses and identifiers into shorter
 * blocks.
 */
function randomStrings(text: string): string[] {
  return [...text.matchAll(LONG_RUN)].flatMap(([run]) => {
    const capitals = run.replace(/[^A-Z]/g, '').length;
    const small = run.replace(/[^a-z]/g, '').length;
    const letters = capitals + small;
    if (letters < 2) return [];
    if (/\d/.test(run)) return [run];
    return small > 0 && capitals / letters >= RANDOM_CAPITALS ? [run] : [];
  });
}

/**
 * The text as the password and code rules read it: without accents, with straight apostrophes. The
 * case stays, for the value of a password; the rules themselves ignore it.
 */
export function normalized(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u2018\u2019\u02bc]/g, "'");
}

/** Phrases that name a password or a code without giving one: left out before the rules run. */
const HARMLESS = new RegExp(
  String.raw`\b(?:` +
    [
      String.raw`gestionnaires?\s+de\s+mots?[\s-]+de[\s-]+passe`,
      String.raw`password\s+managers?`,
      String.raw`codes?\s+postale?s?`,
      String.raw`code\s+de\s+la\s+route`,
      String.raw`dress\s+code`,
      String.raw`code\s+source`,
      String.raw`code\s+insee`,
    ].join('|') +
    String.raw`)\b`,
  'gi',
);

/** What introduces a value: a colon, an equals sign, « est », « c'est », « vaut », « is ». */
const VALUE_INTRO = String.raw`(?:[:=]|\b(?:est|c'est|vaut|is)\b)`;

/** Up to `count` words between a name and its value: « mot de passe du wifi : … ». */
function wordsBetween(count: number): string {
  return String.raw`(?:[\s,]+[^\s:=,]+){0,${String(count)}}?`;
}

/**
 * A value introduced after the name, a few words later: « … du wifi : maison ». With `value`, the
 * value must also match it (a lookahead on the word after the introduction).
 */
function introducedValue(count: number, value = ''): string {
  return wordsBetween(count) + String.raw`[\s,]*` + VALUE_INTRO + String.raw`\s*` + value + '\\S';
}

/** A word with three digits at least: « 4512 », « 45B12 ». */
const THREE_DIGITS = String.raw`(?=\S*\d\S*\d\S*\d)`;

/**
 * A value that looks like a key: letters and digits mixed, five characters at least (« hunter2 »,
 * « abcd-1234 »), or eight digits at least. « 4G », « 2012 », « 64 » or « 29,99 » are none.
 */
const KEY_VALUE = String.raw`(?=(?=\S*\p{L})(?=\S*\d)\S{5}|\d{8})`;

const PASSWORD_NAME = String.raw`\b(?:mots?[\s-]+de[\s-]+passe|mdp|password|passwd|pwd|passcode)\b`;

const PASSWORD_PATTERNS: readonly RegExp[] = [
  // A passphrase is words: any value given counts.
  new RegExp(String.raw`\b(?:passphrase|phrase\s+secrete)\b` + introducedValue(6)),
  // « my password's hunter2 ».
  new RegExp(PASSWORD_NAME + String.raw`'s\s*\S`),
  // « mot de passe wifi hunter2 »: a word of letters and digits a few words later.
  new RegExp(PASSWORD_NAME + wordsBetween(3) + String.raw`[\s,]+(?=\S*[a-z])(?=\S*\d)`),
  // « mot de passe 4821 ».
  new RegExp(PASSWORD_NAME + String.raw`\s+\d{4,}`),
];

/** A password given after an introduction: its first word, and what follows it. */
const PASSWORD_VALUE = new RegExp(
  PASSWORD_NAME + wordsBetween(6) + String.raw`[\s,]*` + VALUE_INTRO + String.raw`\s*(\S+)(.*)$`,
  'i',
);

/** Words that say something of a password without giving it, when they end the fact. */
const NOT_A_PASSWORD: ReadonlySet<string> = new Set([
  'oublie',
  'oubliee',
  'perdu',
  'perdue',
  'change',
  'changee',
  'note',
  'notee',
  'enregistre',
  'enregistree',
  'dans',
  'sur',
  'chez',
  'ici',
  'ailleurs',
  'simple',
  'complique',
  'faible',
  'fort',
  'solide',
  'long',
  'court',
  'secret',
  'securise',
  'inconnu',
  'partage',
  'expire',
  'bloque',
  'nouveau',
  'ancien',
  'identique',
  'pareil',
  'different',
  'introuvable',
  'vide',
  'faux',
  'correct',
  'bon',
  'mauvais',
]);

/** Punctuation that ends a word or a fact without being part of a password. */
const TRAILING_PUNCTUATION = /[.,;:!?)\]»"']+$/;

/**
 * Whether the value given after « mot de passe : » looks like one: a word with a digit (not a
 * short number, « 4 chiffres »), a symbol, or capitals inside; or a last word that is not a
 * common one (« soleil », not « oublié »).
 */
function looksLikePassword(word: string, rest: string): boolean {
  const value = word.replace(TRAILING_PUNCTUATION, '');
  if (/\d/.test(value)) return !/^\d{1,3}$/.test(value);
  if (/[^\p{L}\p{N}'-]/u.test(value)) return true;
  if (/\p{Lu}/u.test(value.slice(1)) && /\p{Ll}/u.test(value)) return true;
  if (rest.replace(/[\s.,;:!?)\]»"']/g, '') !== '') return false;
  return value !== '' && !NOT_A_PASSWORD.has(value.toLowerCase());
}

/** Whether the text gives a password after an introduction (`looksLikePassword`). */
function givesPassword(text: string): boolean {
  const match = PASSWORD_VALUE.exec(text);
  return match !== null && looksLikePassword(match[1] ?? '', match[2] ?? '');
}

/** The names of a code that is always secret. */
const SECRET_CODE = String.raw`(?:${[
  'digicode',
  String.raw`code\s+pin`,
  String.raw`code\s+puk`,
  'puk',
  'cvv',
  'cvc',
  'cryptogramme',
  String.raw`code\s+secret`,
  String.raw`code\s+confidentiel`,
  String.raw`code\s+d'acces`,
  String.raw`code\s+d'entree`,
  String.raw`code\s+(?:de\s+(?:la\s+|l')?|du\s+)?(?:porte|immeuble|portail|garage|alarme|coffre|cadenas|carte|telephone|deverrouillage|securite)`,
  String.raw`code\s+(?:du\s+|de\s+(?:la\s+|l'|mon\s+|ma\s+)?)?(?:wifi|wi-fi)`,
  String.raw`cle\s+(?:du\s+|de\s+(?:la\s+|l'|mon\s+|ma\s+)?)?(?:wifi|wi-fi|wpa)`,
].join('|')})`;

const CODE_PATTERNS: readonly RegExp[] = [
  // A secret code given after a colon or « est », or as a word with three digits at least.
  new RegExp(
    String.raw`\b${SECRET_CODE}\b(?:` +
      introducedValue(4) +
      '|' +
      wordsBetween(4) +
      String.raw`[\s,]+` +
      THREE_DIGITS +
      ')',
  ),
  // Any code given with three digits: « code : 1234 », « le code est 12B4 ».
  new RegExp(String.raw`\bcode\b` + introducedValue(3, THREE_DIGITS)),
  // « le code 2580 », but not « code 8 heures par jour » nor « Code 46 ».
  /\bcode\s+\d{3,}/,
  // « PIN 1234 », « PIN : 1234 ».
  new RegExp(String.raw`\bpin\s*` + VALUE_INTRO + String.raw`?\s*\d{4,}`),
];

/**
 * A key, a token, a licence or a wifi given with a value that looks like a key: « Sa clé API est
 * a8f3k29 », « Le wifi de la maison : soleil42 », but not « Wifi : 100 Mb/s ».
 */
const NAMED_KEY = new RegExp(
  String.raw`\b(?:cles?|tokens?|jetons?|licences?|wi-?fi)\b` + introducedValue(4, KEY_VALUE),
  'u',
);

/** Whether a run of letters and digits mixes them as a random string does (`randomStrings`). */
function readsRandom(run: string): boolean {
  const capitals = run.replace(/[^A-Z]/g, '').length;
  const small = run.replace(/[^a-z]/g, '').length;
  const letters = capitals + small;
  return /\d/.test(run) && small > 0 && capitals / letters >= RANDOM_CAPITALS;
}

/** Letters, digits, slashes and plus signs in one block, as base64 writes them. */
const BASE64_RUN = /[A-Za-z0-9+/]{30,}={0,2}/g;

/**
 * Whether the text holds a long base64 string split by `/` or `+` (an AWS secret key, say): 30
 * characters at least, with digits, small letters and a quarter of capitals at least. A path or
 * an address has few capitals; a fraction has no letter.
 */
function hasBase64String(text: string): boolean {
  return [...text.matchAll(BASE64_RUN)].some(
    ([run]) => /[+/]/.test(run) && readsRandom(run.replace(/[+/=]/g, '')),
  );
}

/**
 * An identifier of a key given a value, as a configuration file writes it, whatever its case:
 * `API_KEY=…`, `api_key: …`, `apikey=…`, `GITHUB_TOKEN=…`, `Client_Secret: …`, `DB_PASSWORD=…`.
 * The name holds an underscore before `token`, `secret`, `password` or `key` (or is `apikey`):
 * plain words never match, nor a name without a value on its line.
 */
const KEY_ASSIGNMENT =
  /(?<![\w-])(?:apikey|[a-z0-9_]*_(?:token|secret|password|passwd|pwd|key))[ \t]*[:=][ \t]*\S/i;

/** What kind of secret the fact holds, `undefined` when the filter finds none. */
export function findSecret(text: string): SecretKind | undefined {
  // Full-width letters and digits, no-break spaces and the like read as their plain forms.
  const plain = text.normalize('NFKC');
  if (hasKnownKey(plain) || KEY_ASSIGNMENT.test(plain)) return 'key';
  if (hasCardNumber(plain)) return 'card';
  const cased = normalized(plain).replace(HARMLESS, ' _ ');
  const words = cased.toLowerCase();
  if (PASSWORD_PATTERNS.some((pattern) => pattern.test(words)) || givesPassword(cased)) {
    return 'password';
  }
  if (CODE_PATTERNS.some((pattern) => pattern.test(words))) return 'code';
  if (NAMED_KEY.test(words)) return 'key';
  if (randomStrings(plain).length > 0 || hasBase64String(plain)) return 'random';
  return undefined;
}
