/**
 * What a fact must never hold: a card number, a key or a token, a long random string, a password
 * or a code. Murphy is told not to save them; this filter refuses those it can recognize, whatever
 * writes the fact (Murphy, or the owner by hand). It lowers the risk without removing it: a secret
 * written out in words still passes, and the line under the reply shows it to the owner.
 */
export type SecretKind = 'card' | 'key' | 'random' | 'password' | 'code';

/** Keys and tokens with a known prefix, read on the text as written. */
const KEY_PATTERNS: readonly RegExp[] = [
  // OpenAI, Anthropic and the many services that copied their `sk-` keys.
  /\bsk-[A-Za-z0-9_-]{20,}/,
  // Stripe secret and restricted keys.
  /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/,
  // GitHub tokens, classic and fine-grained.
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}/,
  // AWS access keys.
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[A-Za-z0-9_-]{30,}/,
  /\bhf_[A-Za-z0-9]{30,}/,
  /\bnpm_[A-Za-z0-9]{30,}/,
  /\btskey-[A-Za-z0-9-]{16,}/,
  // A JSON web token: its header and its payload, both JSON objects in base64url.
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./,
  /BEGIN [A-Z ]*PRIVATE KEY/,
];

/** Digits in groups split by one space or one dash, as a card number is written. */
const DIGIT_GROUPS = /\d+(?:[ -]\d+)*/g;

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
 * Whether the text holds a card number: whole groups of digits in a row, 13 to 19 digits in all,
 * passing the Luhn checksum. A phone number (10 or 11 digits) is too short to be one.
 */
function hasCardNumber(text: string): boolean {
  for (const [run] of text.matchAll(DIGIT_GROUPS)) {
    const groups = run.split(/[ -]/);
    for (let first = 0; first < groups.length; first += 1) {
      let digits = '';
      for (const group of groups.slice(first)) {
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
 * Whether the text holds a long random string: 20 letters and digits in a row, with a digit, or
 * with capitals and small letters mixed like base64. A long word has no digit, a long number no
 * letter; dashes, dots and slashes split addresses and identifiers into shorter blocks.
 */
function hasRandomString(text: string): boolean {
  for (const [run] of text.matchAll(LONG_RUN)) {
    const capitals = run.replace(/[^A-Z]/g, '').length;
    const small = run.replace(/[^a-z]/g, '').length;
    const letters = capitals + small;
    if (letters < 2) continue;
    if (/\d/.test(run)) return true;
    if (small > 0 && capitals / letters >= RANDOM_CAPITALS) return true;
  }
  return false;
}

/**
 * The text as the password and code rules read it: small letters, without accents, with straight
 * apostrophes.
 */
function normalized(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[‘’ʼ]/g, "'");
}

/** Phrases that name a password or a code without giving one: left out before the rules run. */
const HARMLESS =
  /\b(?:gestionnaires? de mots? de passe|password managers?|codes? postale?s?|code de la route|dress code|code source|code insee)\b/g;

/** What introduces a value: a colon, an equals sign, « est », « c'est », « vaut », « is ». */
const VALUE_INTRO = String.raw`(?:[:=]|\b(?:est|c'est|vaut|is)\b)`;

/** Up to `count` words between a name and its value: « mot de passe du wifi : … ». */
function wordsBetween(count: number): string {
  return String.raw`(?:[\s,]+[^\s:=,]+){0,${String(count)}}?`;
}

/** A value introduced after the name, a few words later: « … du wifi : maison ». */
function introducedValue(count: number): string {
  return wordsBetween(count) + String.raw`[\s,]*` + VALUE_INTRO + String.raw`\s*\S`;
}

const PASSWORD = new RegExp(
  String.raw`\b(?:mots? de passe|mdp|password|passwd|pwd|passphrase|phrase secrete)\b` +
    introducedValue(4),
);

/** The names of a code that is always secret. */
const SECRET_CODE = String.raw`(?:digicode|code pin|code puk|puk|cvv|cvc|cryptogramme|code secret|code confidentiel|code d'acces|code d'entree|code de (?:la |l')?(?:porte|immeuble|portail|garage|alarme|coffre|cadenas|carte|telephone|deverrouillage|securite)|code (?:wifi|wi-fi|alarme|porte|portail|immeuble|carte)|cle (?:wifi|wi-fi|wpa))`;

const CODE_PATTERNS: readonly RegExp[] = [
  // A secret code given after a colon or « est », or as a word with three digits at least.
  new RegExp(
    String.raw`\b${SECRET_CODE}\b(?:` +
      introducedValue(4) +
      '|' +
      wordsBetween(4) +
      String.raw`[\s,]+(?=\S*\d\S*\d\S*\d))`,
  ),
  // Any code given with a digit: « code : 1234 », « le code est 12B4 ».
  new RegExp(
    String.raw`\bcode\b` +
      wordsBetween(3) +
      String.raw`[\s,]*` +
      VALUE_INTRO +
      String.raw`\s*(?=\S*\d)`,
  ),
  // « le code 2580 ».
  /\bcode\s+\d/,
  // « PIN 1234 », « PIN : 1234 ».
  new RegExp(String.raw`\bpin\s*` + VALUE_INTRO + String.raw`?\s*\d{4,}`),
];

/** What kind of secret the fact holds, `undefined` when the filter finds none. */
export function findSecret(text: string): SecretKind | undefined {
  if (KEY_PATTERNS.some((pattern) => pattern.test(text))) return 'key';
  if (hasCardNumber(text)) return 'card';
  const words = normalized(text).replace(HARMLESS, ' _ ');
  if (PASSWORD.test(words)) return 'password';
  if (CODE_PATTERNS.some((pattern) => pattern.test(words))) return 'code';
  if (hasRandomString(text)) return 'random';
  return undefined;
}
