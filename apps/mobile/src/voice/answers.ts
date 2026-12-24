/**
 * The words that answer a card aloud in the hands-free mode (#415), as the owner chose them in the
 * mockup, and those an answer starts with besides (#515): an answer starts with one of them, and
 * goes on with words of the same sense or polite ones only (« Oui, je confirme », « Non merci »);
 * anything else is not understood. They are compared once written plainly (`plainWords`): no
 * case, no punctuation, no hyphen, a straight apostrophe.
 */
const YES = [
  'oui',
  'ouais',
  'ok',
  'okay',
  'exactement',
  'vas-y',
  'confirme',
  'je confirme',
  'd’accord',
  'c’est bon',
];
const NO = ['non', 'annule', 'laisse tomber'];
/** What may follow an answer without changing it. */
const NEUTRAL = ['merci', 'merci beaucoup', 's’il te plaît', 's’il te plait', 'murphy', 'c’est ça'];
/**
 * A deletion asks for a plain « oui » (mockup, section 4), which anything may follow but a word
 * that holds it back (#515).
 */
const STRICT_YES = 'oui';
const HOLD_BACK = ['non', 'attends', 'attend', 'mais'];

/** What was said, written plainly: lower case, words separated by single spaces. */
function plainWords(text: string): string {
  return text
    .toLocaleLowerCase('fr-FR')
    .replace(/[’‘`]/gu, "'")
    .replace(/[^\p{L}\p{N}']+/gu, ' ')
    .replace(/'\s*/gu, "'")
    .trim();
}

/** Phrases as lists of plain words, to be found at a place in what was said. */
const phrases = (list: readonly string[]) => list.map((phrase) => plainWords(phrase).split(' '));
const YES_PHRASES = phrases(YES);
const NO_PHRASES = phrases(NO);
const NEUTRAL_PHRASES = phrases(NEUTRAL);

/** Whether `words` hold `phrase` from `at`. */
function holdsAt(words: readonly string[], at: number, phrase: readonly string[]): boolean {
  return phrase.every((word, index) => words[at + index] === word);
}

/** Whether `words`, from `at` to their end, are only phrases of `allowed`, one after the other. */
function onlyOf(words: readonly string[], at: number, allowed: readonly string[][]): boolean {
  if (at === words.length) return true;
  return allowed.some(
    (phrase) => holdsAt(words, at, phrase) && onlyOf(words, at + phrase.length, allowed),
  );
}

/** Whether `words` are an answer of `sense`: one of its phrases first, then same or polite ones. */
function answers(words: readonly string[], sense: readonly string[][]): boolean {
  return (
    words.length > 0 &&
    onlyOf(words, 0, [...sense, ...NEUTRAL_PHRASES]) &&
    sense.some((phrase) => holdsAt(words, 0, phrase))
  );
}

/**
 * The answer to a card in what the recognition heard: `yes`, `no`, or `null` when it is neither.
 * `strict`: the card deletes something, only « oui » confirms it, whatever follows but « non »,
 * « attends » or « mais ».
 */
export function answerOf(heard: string, { strict = false } = {}): 'yes' | 'no' | null {
  const said = plainWords(heard);
  const words = said === '' ? [] : said.split(' ');
  if (strict) {
    if (words[0] === STRICT_YES && !words.some((word) => HOLD_BACK.includes(word))) return 'yes';
  } else if (answers(words, YES_PHRASES)) return 'yes';
  if (answers(words, NO_PHRASES)) return 'no';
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
