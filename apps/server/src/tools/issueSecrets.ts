import { findSecret, normalized, type SecretKind } from '../memory/secrets.js';

/**
 * The filter of the title and the text of an issue, read as the model or the owner wrote them
 * (before `neutralized`): the repository is public. It refuses everything the memory's filter
 * (`findSecret`) refuses, on the whole text and on each of its lines, but for three exceptions,
 * taken out of the text first:
 * - the name of a secret followed by a state, never by a value: « est refusé », « sont
 *   invalides », « reste vide », « n'est pas accepté », « ne marche pas » (`STATE_PHRASE`,
 *   `NEGATION`); a value after `:` or `=` stays a value;
 * - `code` or `erreur` followed by a number of three digits, an HTTP or error code (`code 500`);
 * - a hexadecimal of 7 to 40 characters, a commit, unless a secret is named a few words before it
 *   on its line or it follows `:` or `=` (`token: <hex>`, `GITHUB_TOKEN=<hex>`).
 * It also refuses what the memory's filter lets through: an IBAN that passes its check, a
 * `Bearer` token, and a value given to `secret`, `pass` or `motdepasse` after `:` or `=`.
 */
export type IssueSecretKind = SecretKind | 'iban';

/** The common states of a secret, with their agreements, without accents. */
const STATE = String.raw`(?:refuse|masque|incorrect|invalide|expire|oublie|demande|affiche|vide|accepte|perdu)(?:e?s?)`;

/** « est refusé », « sont invalides », « reste bien vide »: a state, no value. */
const STATE_PHRASE = new RegExp(
  String.raw`\b(?:est|sont|etait|reste|restent)\s+(?:(?:bien|toujours|encore|deja)\s+)?${STATE}\b`,
  'giu',
);

/** « n'est pas accepté », « n'est plus demandé », « ne marche pas »: a closed list. */
const NEGATION = new RegExp(
  String.raw`\b(?:n'(?:est|etait|a)|ne\s+(?:marche|fonctionne|passe|marchait|fonctionnait))\s+(?:pas|plus|jamais)\b(?:\s+${STATE}\b)?`,
  'giu',
);

/** An HTTP or error code: `code 500`, `erreur 404`, never four digits. */
const ERROR_CODE = /\b(?:code|erreur)\s+\d{3}(?![\p{L}\p{N}])/giu;

/**
 * A hexadecimal of 7 to 40 characters, in one case, with a letter and a digit, standing alone (not
 * the end of `sk-…` nor a piece of base64): a commit's SHA, short or full.
 */
const HEXADECIMAL =
  /(?<![\w+.-])(?:(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}|(?=[0-9A-F]*[A-F])(?=[0-9A-F]*\d)[0-9A-F]{7,40})(?![\w+-])/gu;

/** The name of a secret, a few words before a hexadecimal, makes it a value. */
const SECRET_WORD = new RegExp(
  String.raw`\b(?:mots?[\s-]+de[\s-]+passe|motdepasse|mdp|password|passwd|pwd|pass|passcode|passphrase|code|pin|puk|cvv|cvc|digicode|cles?|keys?|tokens?|jetons?|secrets?|licences?|bearer|api|apikey)\b|_(?:key|token|secret|password)\b`,
  'iu',
);

/** How many words before a hexadecimal a secret named makes it a value. */
const HEXADECIMAL_WINDOW = 6;

/** Right after `:` or `=`, quotes allowed: a value. */
const AFTER_ASSIGNMENT = /[:=]\s*["'“«]?$/u;

/** Whether the hexadecimal at `index` is a value: after `:` or `=`, or a secret named before. */
function isValue(text: string, index: number): boolean {
  const line = text.slice(text.lastIndexOf('\n', index - 1) + 1, index);
  if (AFTER_ASSIGNMENT.test(line.trimEnd())) return true;
  return SECRET_WORD.test(
    line
      .split(/\s+/)
      .slice(-HEXADECIMAL_WINDOW - 1)
      .join(' '),
  );
}

/** The text without its exceptions: what is left is read as the memory's filter reads a fact. */
function withoutExceptions(text: string): string {
  const plain = normalized(text.normalize('NFKC'))
    .replace(STATE_PHRASE, ' _ ')
    .replace(NEGATION, ' _ ')
    .replace(ERROR_CODE, ' _ ');
  return plain.replace(HEXADECIMAL, (hexadecimal: string, index: number, whole: string) =>
    isValue(whole, index) ? hexadecimal : ' _ ',
  );
}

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
function hasIban(text: string): boolean {
  for (const [candidate] of text.toUpperCase().matchAll(IBAN_CANDIDATE)) {
    const compact = candidate.replace(/ /g, '');
    for (let length = compact.length; length >= IBAN_MIN_LENGTH; length -= 1) {
      if (passesIbanCheck(compact.slice(0, length))) return true;
    }
  }
  return false;
}

/** A token sent as an HTTP header writes it. */
const BEARER = /\bbearer\s+[\w.~+/-]{16,}/i;

/** A value given to a name the memory's filter does not know: `secret: …`, `pass = …`. */
const NAMED_VALUE = /\b(?:secrets?|pass|motdepasse)\s*[:=]\s*\S/i;

/** What kind of secret the title or the text of an issue holds, `undefined` when none is found. */
export function findIssueSecret(text: string): IssueSecretKind | undefined {
  const rest = withoutExceptions(text);
  if (hasIban(rest)) return 'iban';
  for (const part of [rest, ...rest.split('\n')]) {
    const kind = findSecret(part);
    if (kind !== undefined) return kind;
  }
  if (BEARER.test(rest) || NAMED_VALUE.test(rest)) return 'key';
  return undefined;
}
