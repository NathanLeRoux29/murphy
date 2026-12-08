/**
 * The greeting phrases of « Nouvelle discussion » (#262): one drawn once per visit of the screen,
 * from a list that depends on the moment of the day and, on weekends, mixed with weekend phrases.
 * The personalized phrases prepared by Murphy on the server (#263, #264) join through
 * `pickGreeting`, read from the phone's cache: they are drawn alone when there are any, the
 * pre-registered phrases staying for when there are none (#298).
 */

import type { Greeting as SharedGreeting, GreetingPeriod } from '@murphy/shared';

import type { CachedGreetings } from '../greetings/cache';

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
 * The phrases of each moment: short, informal, at least four each, all warm (maquette « accueil
 * v2 », section 3). They are the fallback only: Murphy's own phrases of the day, when the cache
 * holds some for the current moment, are drawn alone. Every one keeps the default second line for
 * now; a phrase that wants its own will say so here.
 */
export const MOMENT_GREETINGS: Readonly<Record<Moment, readonly Greeting[]>> = Object.freeze({
  morning: [
    phrase('Bonjour ! Bien dormi ?'),
    phrase('Bonjour ! Prêt pour la journée ?'),
    phrase('Un café, et on s’y met ensemble ?'),
    phrase('Bonjour ! Une idée pour aujourd’hui ?'),
  ],
  noon: [
    phrase('Bon appétit !'),
    phrase('Une petite pause ensemble ?'),
    phrase('Salut ! Envie de souffler un peu ?'),
    phrase('Bon appétit ! Je suis là si besoin.'),
  ],
  afternoon: [
    phrase('Comment se passe ta journée ?'),
    phrase('Salut ! Besoin d’un coup de main ?'),
    phrase('Une question pour cet après-midi ?'),
    phrase('Salut ! Je suis tout à toi.'),
  ],
  evening: [
    phrase('Bonsoir ! Ta journée s’est bien passée ?'),
    phrase('Bonsoir ! Envie de te poser un peu ?'),
    phrase('Salut ! Qu’est-ce qu’on fait ce soir ?'),
    phrase('Bonsoir ! Une envie pour ce soir ?'),
  ],
  night: [
    phrase('Encore debout ? Je suis là.'),
    phrase('Une dernière chose avant de dormir ?'),
    phrase('Tu ne dors pas ? On discute un peu ?'),
    phrase('Il est tard, prends soin de toi.'),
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

/** The day of an instant in the phone's time zone, `AAAA-MM-JJ`, as the server asks it. */
export function localDateOf(now: Date): string {
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${String(now.getFullYear())}-${month}-${day}`;
}

/** The period of the server for each moment of the app: the app says « noon », the server « midday ». */
const PERIOD_OF_MOMENT: Readonly<Record<Moment, GreetingPeriod>> = Object.freeze({
  morning: 'morning',
  noon: 'midday',
  afternoon: 'afternoon',
  evening: 'evening',
  night: 'night',
});

/** A greeting of the server, as the app shows it: the server's subtitle is the second line. */
function greetingOf(shared: SharedGreeting): Greeting {
  return { title: shared.title, question: shared.subtitle };
}

/**
 * The personalized phrases this visit may draw: the cache's, when it is today's and their period
 * is the current moment, turned into the app's own phrases. Yesterday's cache, another moment's
 * phrases or no cache at all draw nothing.
 */
export function personalizedOf(cached: CachedGreetings | null, now: Date): Greeting[] {
  if (cached?.date !== localDateOf(now)) return [];
  const period = PERIOD_OF_MOMENT[momentOf(now)];
  return cached.greetings.filter((greeting) => greeting.period === period).map(greetingOf);
}

export interface GreetingChoice {
  /** The instant of the draw: its local hour picks the moment, its local day the weekend. */
  now: Date;
  /** The draw: a number in [0, 1), `Math.random` by default. Given by the tests. */
  random?: () => number;
  /**
   * The phrases Murphy prepared from its memory, that this visit may draw (`personalizedOf`):
   * today's, of the current moment. When there is at least one, it is drawn only among them;
   * the pre-registered phrases stay for when there is none.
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
 * The greeting phrase of a visit. Murphy's own phrases of the day, when there is at least one for
 * the current moment, are drawn alone: they are what the visit came for. Without any — first
 * launch, nothing prepared yet — the moment's list serves, joined by the weekend's phrases on a
 * Saturday or a Sunday by day, but not at night, where the weekend brings nothing of its own.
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
    : [...MOMENT_GREETINGS[moment]];
  return drawIn(pool, random);
}
