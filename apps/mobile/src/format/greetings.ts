/**
 * The greeting phrases of « Nouvelle discussion » (#262): one drawn once per visit of the screen,
 * from a list that depends on the moment of the day and, on weekends, mixed with weekend phrases.
 * The personalized phrases (memory-based, #264) will join through `pickGreeting`.
 */

/** A greeting phrase: a title line, then a second line. */
export interface Greeting {
  title: string;
  question: string;
}

/** The second line of a greeting, unless it says otherwise. */
export const DEFAULT_GREETING_QUESTION = 'De quoi veux-tu parler ?';

/** A phrase of the given title with the default second line. */
function phrase(title: string): Greeting {
  return { title, question: DEFAULT_GREETING_QUESTION };
}

/** The greeting of the very first visit, when no conversation exists yet: Murphy introduces itself. */
export const INTRO_GREETING: Greeting = phrase('Salut, moi c’est Murphy.');

/** The moments of the day, in the phone's time zone: morning 5–11, noon 11–14, afternoon 14–18, evening 18–23, night 23–5. */
export type Moment = 'morning' | 'noon' | 'afternoon' | 'evening' | 'night';

/**
 * The phrases of each moment: short, informal, at least four each. Every one keeps the default
 * second line for now; a phrase that wants its own will say so here.
 */
export const MOMENT_GREETINGS: Readonly<Record<Moment, readonly Greeting[]>> = Object.freeze({
  morning: [
    phrase('Bonjour ! Bien dormi ?'),
    phrase('Café d’abord, ou on attaque direct ?'),
    phrase('Salut ! Prêt à commencer la journée ?'),
    phrase('Bonjour ! Une idée pour aujourd’hui ?'),
  ],
  noon: [
    phrase('Bon appétit ! Une pause pour discuter ?'),
    phrase('Salut ! On se retrouve après le déjeuner ?'),
    phrase('Midi ! Une question à emporter ?'),
    phrase('Bon, on mange quoi ce midi ?'),
  ],
  afternoon: [
    phrase('Salut ! Comment avance ta journée ?'),
    phrase('Salut ! Besoin d’un coup de main ?'),
    phrase('Une question pour cet après-midi ?'),
    phrase('Salut ! On avance bien ?'),
  ],
  evening: [
    phrase('Bonsoir ! Ta journée s’est bien passée ?'),
    phrase('Bonsoir ! On débriefe la journée ?'),
    phrase('Salut ! Qu’est-ce qu’on fait ce soir ?'),
    phrase('Bonsoir ! Une envie pour ce soir ?'),
  ],
  night: [
    phrase('Encore debout ? Je suis là.'),
    phrase('Il est tard, mais je ne dors pas, moi.'),
    phrase('Encore une chose avant de dormir ?'),
    phrase('Chut… on parle tout bas ?'),
  ],
});

/**
 * The phrases of the weekend (Saturday and Sunday), mixed into the moment's list when the day is
 * one of them.
 */
export const WEEKEND_GREETINGS: readonly Greeting[] = Object.freeze([
  phrase('C’est le week-end ! Un plan en tête ?'),
  phrase('Bon week-end ! On en profite ?'),
  phrase('Salut ! Quoi de neuf ce week-end ?'),
  phrase('Week-end ! Une idée de sortie ?'),
]);

/** The moment of an instant, in the phone's time zone. */
export function momentOf(now: Date): Moment {
  const hour = now.getHours();
  if (hour >= 5 && hour < 11) return 'morning';
  if (hour >= 11 && hour < 14) return 'noon';
  if (hour >= 14 && hour < 18) return 'afternoon';
  if (hour >= 18 && hour < 23) return 'evening';
  return 'night';
}

export interface GreetingChoice {
  /** The instant of the draw: its local hour picks the moment, its local day the weekend. */
  now: Date;
  /** The draw: a number in [0, 1), `Math.random` by default. Given by the tests. */
  random?: () => number;
  /**
   * The phrases Murphy prepared from its memory (#264). Empty for now: when there is at least one,
   * the draw happens among them alone, instead of the moment's list.
   */
  personalized?: readonly Greeting[];
}

/** Draws one greeting among `pool`. */
function drawIn(pool: readonly Greeting[], random: () => number): Greeting {
  // Clamped: a `random` of 1 (out of its [0, 1) contract) must stay in the list, not miss it.
  const index = Math.min(Math.floor(random() * pool.length), pool.length - 1);
  const drawn = pool[index];
  // The lists always hold at least one phrase: a clamped draw cannot miss.
  if (drawn === undefined) throw new Error('Empty greeting pool.');
  return drawn;
}

/**
 * The greeting phrase of a visit: among the personalized phrases when there are any, otherwise
 * among the moment's list, joined by the weekend's phrases on a Saturday or a Sunday by day — but
 * not at night, where the weekend brings nothing of its own.
 */
export function pickGreeting({
  now,
  random = Math.random,
  personalized = [],
}: GreetingChoice): Greeting {
  if (personalized.length > 0) return drawIn(personalized, random);
  const moment = momentOf(now);
  const weekend = (now.getDay() === 0 || now.getDay() === 6) && moment !== 'night';
  const pool = weekend
    ? [...MOMENT_GREETINGS[moment], ...WEEKEND_GREETINGS]
    : MOMENT_GREETINGS[moment];
  return drawIn(pool, random);
}
