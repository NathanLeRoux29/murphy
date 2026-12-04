import {
  HARMLESS,
  hasCardNumber,
  hasKnownKey,
  normalized,
  randomStrings,
} from '../memory/secrets.js';

/**
 * What an issue must never hold, its repository being public: the values of secrets, not their
 * names. A bug report speaks of « mot de passe », « code d'accès », « code 500 » or a commit, and
 * passes; `mot de passe : hunter2`, `code 4829`, a known token, a card number, an IBAN or a long
 * random string is refused. Stricter than the memory's filter (`memory/secrets.ts`) on what a value
 * is, and sharing its rules for tokens, cards and random strings.
 */
export type IssueSecretKind = 'key' | 'card' | 'iban' | 'password' | 'code' | 'random';

/** A commit's SHA, short or full: no secret, however random it looks. */
const COMMIT_SHA = /^[0-9a-f]{7,40}$/i;

/** An IBAN as written: a country, two check digits, then letters and digits, spaced or not. */
const IBAN_CANDIDATE = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]){11,30}\b/g;
const IBAN_MIN_LENGTH = 15;

/** The ISO 13616 check of an IBAN: its letters as numbers, the whole modulo 97 is 1. */
function passesIbanCheck(iban: string): boolean {
  let remainder = 0;
  for (const character of iban.slice(4) + iban.slice(0, 4)) {
    for (const digit of String(Number.parseInt(character, 36))) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/** Whether the text holds an IBAN that passes its check, the words after it left out. */
function hasIban(plain: string): boolean {
  for (const [candidate] of plain.toUpperCase().matchAll(IBAN_CANDIDATE)) {
    const compact = candidate.replace(/ /g, '');
    for (let length = compact.length; length >= IBAN_MIN_LENGTH; length -= 1) {
      if (passesIbanCheck(compact.slice(0, length))) return true;
    }
  }
  return false;
}

const PASSWORD_NAMES = String.raw`mots?[\s-]+de[\s-]+passe|mdp|password|passwd|pwd|passcode|passphrase|phrase\s+secrete`;
const CODE_NAMES = String.raw`digicode|code|pin|puk|cvv|cvc|cryptogramme`;
const KEY_NAMES = String.raw`cles?|keys?|tokens?|jetons?|secrets?|licences?|wi-?fi`;

/** The name of a secret, on the text without accents, in small letters. */
const SECRET_NAME = new RegExp(
  String.raw`\b(?:(${PASSWORD_NAMES})|(${CODE_NAMES})|(${KEY_NAMES}))\b`,
  'g',
);

/** Codes a bug report names without any secret in them: « code d'erreur 503 », « code HTTP ». */
const HARMLESS_CODES =
  /\bcodes?\s+(?:d'erreur|erreur|http|de\s+retour|de\s+statut|retour|status|statut|source)\b/g;

/** How many words after the name of a secret its value may come. */
const VALUE_WINDOW = 6;

/** What introduces a value: « : », « = », « est », « c'est », « vaut », « is ». */
const INTRODUCTION = new Set([':', '=', 'est', "c'est", 'vaut', 'is']);

/**
 * A value as a key is written: five characters at least, letters and digits mixed, but no commit
 * (`abc123` is one, `3f2a9c1` is a commit).
 */
function looksLikeKey(value: string): boolean {
  return (
    /^[\p{L}\p{N}_\-!@#$%^&*+~]{5,}$/u.test(value) &&
    /\p{L}/u.test(value) &&
    /\d/.test(value) &&
    !COMMIT_SHA.test(value)
  );
}

/** The words after the name of a secret, up to the end of its sentence or its line. */
function wordsAfter(text: string, from: number): string[] {
  const rest = text.slice(from).split(/[.!?](?:\s|$)|\n/, 1)[0] ?? '';
  return (rest.match(/[:=]|[^\s:=]+/g) ?? [])
    .slice(0, VALUE_WINDOW)
    .map((word) => word.replace(/^["'«([]+|[,;!?)\]»"'.]+$/g, ''));
}

/**
 * Whether a value follows the name: a key-like word a few words later, or four digits at least
 * right after the name or its introduction (`code 4829`, `PIN : 1234`, never `code 500`).
 */
function givesValue(words: readonly string[]): boolean {
  return words.some(
    (word, index) =>
      looksLikeKey(word) ||
      (/^\d{4,}$/.test(word) && (index === 0 || INTRODUCTION.has(words[index - 1] ?? ''))),
  );
}

/** The kind of the first secret named with its value in the text, if any. */
function namedSecret(plain: string): IssueSecretKind | undefined {
  const words = normalized(plain)
    .toLowerCase()
    .replace(HARMLESS, ' _ ')
    .replace(HARMLESS_CODES, ' _ ');
  for (const match of words.matchAll(SECRET_NAME)) {
    if (!givesValue(wordsAfter(words, match.index + match[0].length))) continue;
    if (match[1] !== undefined) return 'password';
    return match[2] !== undefined ? 'code' : 'key';
  }
  return undefined;
}

/** What kind of secret the title or the text of an issue holds, `undefined` when none is found. */
export function findIssueSecret(text: string): IssueSecretKind | undefined {
  // Full-width letters and digits, no-break spaces and the like read as their plain forms.
  const plain = text.normalize('NFKC');
  if (hasKnownKey(plain)) return 'key';
  if (hasIban(plain)) return 'iban';
  if (hasCardNumber(plain)) return 'card';
  const named = namedSecret(plain);
  if (named !== undefined) return named;
  if (randomStrings(plain).some((run) => !COMMIT_SHA.test(run))) return 'random';
  return undefined;
}
