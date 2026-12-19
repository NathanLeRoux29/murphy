/**
 * The words that answer a card aloud in the hands-free mode (#415), as the owner chose them in the
 * mockup: anything else is not understood. They are compared once written plainly
 * (`plainWords`): no case, no punctuation, no hyphen, a straight apostrophe.
 */
const YES = ['oui', 'oui vas-y', 'vas-y', 'confirme', 'd’accord', 'c’est bon'];
const NO = ['non', 'annule', 'laisse tomber'];
/** A deletion asks for a plain « oui » (mockup, section 4). */
const STRICT_YES = ['oui', 'oui vas-y'];

/** What was said, written plainly: lower case, words separated by single spaces. */
function plainWords(text: string): string {
  return text
    .toLocaleLowerCase('fr-FR')
    .replace(/[’‘`]/gu, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .replace(/'\s*/gu, "'")
    .trim();
}

const plainSet = (words: readonly string[]) => new Set(words.map(plainWords));
const YES_WORDS = plainSet(YES);
const STRICT_YES_WORDS = plainSet(STRICT_YES);
const NO_WORDS = plainSet(NO);

/**
 * The answer to a card in what the recognition heard: `yes`, `no`, or `null` when it is neither.
 * `strict`: the card deletes something, only a plain « oui » confirms it.
 */
export function answerOf(heard: string, { strict = false } = {}): 'yes' | 'no' | null {
  const said = plainWords(heard);
  if ((strict ? STRICT_YES_WORDS : YES_WORDS).has(said)) return 'yes';
  if (NO_WORDS.has(said)) return 'no';
  return null;
}

/**
 * What the recognition (Whisper) is known to write over noise or silence, taken from the videos
 * it learnt on: never said by the owner. Compared written plainly, anywhere in what was heard.
 */
const PHANTOMS = [
  'amara.org',
  'sous-titres réalisés',
  'sous-titrage',
  'merci d’avoir regardé',
  'abonnez-vous',
  'n’oubliez pas de vous abonner',
].map(plainWords);

/**
 * Whether what the recognition heard is nothing worth sending (#415): no word at all, or a phrase
 * it makes up over noise. The hands-free mode listens again without sending it.
 */
export function isPhantom(heard: string): boolean {
  const said = plainWords(heard);
  return said === '' || PHANTOMS.some((phantom) => said.includes(phantom));
}
