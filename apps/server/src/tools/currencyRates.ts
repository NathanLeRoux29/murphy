import { readResponseAtMost } from '../web/boundedBody.js';
import { systemTimers, type Timers } from '../timers.js';

/** The daily file of the European Central Bank: public, free, without an account. */
export const ECB_RATES_URL = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml';

/** How long the read of the file may take, answer included. */
export const RATES_TIMEOUT_MS = 10_000;

/** The largest answer read: the file weighs about 2 KiB, the rest is margin. */
export const MAX_RATES_BYTES = 32 * 1024;

/** The most currencies a file may hold: the ECB publishes about thirty. */
export const MAX_CURRENCIES = 100;

/** How long before a new attempt after a failed one: an outage does not retry on every message. */
export const RATES_RETRY_MS = 10 * 60 * 1000;

/** The rates of one daily file: its date, and each currency by its code, one EUR worth so much of it. */
export interface CurrencyRates {
  /** The date the file carries, `YYYY-MM-DD`: what the replies tell as the date of the rate. */
  date: string;
  /** Each currency by its 3-letter code, and how many units of it one EUR is worth, as the file wrote it. */
  rates: Readonly<Record<string, string>>;
}

/** What a call for rates gets: the latest ones, the last known ones (`stale`), or none at all. */
export type RatesOutcome = { ok: true; rates: CurrencyRates; stale: boolean } | { ok: false };

/** Where the rates come from: the reader is injected, so that the tests never reach the network. */
export interface CurrencyRatesService {
  /** Never throws: an unreachable or unreadable bank is an outcome, not a breakdown. */
  rates(): Promise<RatesOutcome>;
}

/** The longest value of an attribute the file may carry: the tags of the real file are shorter. */
const MAX_ATTRIBUTE_LENGTH = 200;

/** The longest rate, in characters, and the range it must stay within: the ECB writes small
 * decimals, and anything else is not the daily file. */
const MAX_RATE_LENGTH = 20;
const MAX_RATE = 1e7;

/** Thrown by `parseEcbRates` on a file it does not read as the daily file of the ECB. */
class RatesFormatError extends Error {}

/**
 * The comments of XML, gone: what they hold is never read. One that never ends makes the file
 * refused first — what follows it could hide anything — so what the removal leaves behind can
 * only be text that stood outside of every comment.
 */
function withoutComments(text: string): string {
  const lastComment = text.lastIndexOf('<!--');
  if (lastComment >= 0 && !text.includes('-->', lastComment + '<!--'.length)) {
    throw new RatesFormatError();
  }
  return text.replace(/<!--[\s\S]{0,10000}?-->/g, '');
}

/** The date of the rates, read and checked as a calendar day: the file carries exactly one. */
function dateOf(text: string): string {
  const dates = [...text.matchAll(/<Cube\s+time\s*=\s*(['"])(\d{4}-\d{2}-\d{2})\1\s*\/?>/g)];
  const match = dates[0];
  if (dates.length !== 1 || match === undefined) throw new RatesFormatError();
  const date = match[2] ?? '';
  const [year, month, day] = [
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)),
    Number(date.slice(8, 10)),
  ];
  const atNoon = new Date(Date.UTC(year, month - 1, day, 12));
  // A date the calendar does not hold (the 30th of February) rolls over: refused.
  if (
    atNoon.getUTCFullYear() !== year ||
    atNoon.getUTCMonth() !== month - 1 ||
    atNoon.getUTCDate() !== day
  ) {
    throw new RatesFormatError();
  }
  return date;
}

/**
 * Reads the daily file of the ECB, strictly and within bounds: no XML parser, hence no entity
 * expansion — the tags are read as plain text by bounded regular expressions, and any entity
 * reference makes the file refused. One date, one entry per currency, no duplicate, at most
 * `MAX_CURRENCIES` of them. The base of the file is EUR, which it does not carry: added at 1.
 */
export function parseEcbRates(text: string): CurrencyRates {
  const file = withoutComments(text);
  if (file.includes('&')) throw new RatesFormatError();
  const date = dateOf(file);
  const rates: Record<string, string> = { EUR: '1' };
  // The attributes are bounded: an opening tag that never closes cannot make the scan wander
  // over the whole file, whatever the number of them.
  const tags = file.matchAll(new RegExp(`<Cube\\b([^>]{0,${String(MAX_ATTRIBUTE_LENGTH)}})>`, 'g'));
  for (const tag of tags) {
    const attributes = tag[1] ?? '';
    const currency = /\bcurrency\s*=\s*(['"])([A-Z]{3})\1/.exec(attributes)?.[2];
    const rate = /\brate\s*=\s*(['"])(\d+(?:\.\d+)?)\1/.exec(attributes)?.[2];
    if (currency === undefined && rate === undefined) continue; // An opening tag, not an entry.
    if (currency === undefined || rate === undefined || rates[currency] !== undefined) {
      throw new RatesFormatError();
    }
    const value = Number(rate);
    if (rate.length > MAX_RATE_LENGTH || !(value > 0) || value >= MAX_RATE) {
      throw new RatesFormatError();
    }
    rates[currency] = rate;
    if (Object.keys(rates).length > MAX_CURRENCIES) throw new RatesFormatError();
  }
  if (Object.keys(rates).length === 1) throw new RatesFormatError();
  return { date, rates };
}

/**
 * The reader of the real file: a GET of the constant address, no header of its own, no redirect
 * followed, a deadline, and an answer read within `MAX_RATES_BYTES`. The address is only
 * replaced by the tests, which point it at a fake bank on a local server.
 */
export function createEcbRatesReader(
  options: { timers?: Timers; url?: string } = {},
): () => Promise<string> {
  const timers = options.timers ?? systemTimers;
  const url = options.url ?? ECB_RATES_URL;
  return async () => {
    const timeout = new AbortController();
    const timer = timers.setTimeout(() => {
      timeout.abort();
    }, RATES_TIMEOUT_MS);
    try {
      const response = await fetch(url, { redirect: 'error', signal: timeout.signal });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error('rates answer refused');
      }
      const bytes = await readResponseAtMost(response, MAX_RATES_BYTES);
      if (bytes === null) throw new Error('rates answer too large');
      return Buffer.from(bytes).toString('utf8');
    } catch {
      // Whatever the failure, it stays ours to name: the caller only needs to know it failed.
      throw new Error('rates unreadable');
    } finally {
      timers.clearTimeout(timer);
    }
  };
}

/** The local day of a timestamp, as the server's clock holds it: the key of the daily cache. */
function dayOf(ms: number): string {
  const day = new Date(ms);
  const year = String(day.getFullYear()).padStart(4, '0');
  const month = String(day.getMonth() + 1).padStart(2, '0');
  const dayOfMonth = String(day.getDate()).padStart(2, '0');
  return `${year}-${month}-${dayOfMonth}`;
}

/**
 * The rates of the ECB, read at most once a day and kept in memory. A call reuses the rates of
 * the day without reading; past a **failed** attempt, it waits `RATES_RETRY_MS` before trying
 * again — a success of the evening before never holds the morning back — and meanwhile answers
 * the last known rates, marked stale; the calls that overlap share one read. Nothing is written
 * anywhere: the cache lives as long as the process.
 */
export function createCurrencyRatesService(options: {
  read: () => Promise<string>;
  now?: () => number;
}): CurrencyRatesService {
  const now = options.now ?? Date.now;
  let current: { rates: CurrencyRates; fetchedOn: string } | undefined;
  let lastFailure = Number.NEGATIVE_INFINITY;
  let inflight: Promise<RatesOutcome> | undefined;

  return {
    rates(): Promise<RatesOutcome> {
      if (inflight !== undefined) return inflight;
      const at = now();
      if (current?.fetchedOn === dayOf(at)) {
        return Promise.resolve({ ok: true, rates: current.rates, stale: false });
      }
      const sinceFailure = at - lastFailure;
      if (sinceFailure >= 0 && sinceFailure < RATES_RETRY_MS) {
        // A failure does not retry on every message: until the delay is over, the last known
        // rates stand, and the absence of any is the answer. A clock that went backwards is a
        // delay long past: a new attempt is allowed at once.
        return Promise.resolve(
          current === undefined ? { ok: false } : { ok: true, rates: current.rates, stale: true },
        );
      }
      // A file that cannot be read is a failure like an unreachable bank: same outcome, same
      // delay before a new attempt.
      inflight = options
        .read()
        .then((text) => {
          const rates = parseEcbRates(text);
          // The day the attempt began, not the one it may have ended on: a read that crosses
          // midnight stays the read of its day.
          current = { rates, fetchedOn: dayOf(at) };
          return { ok: true, rates, stale: false } as const;
        })
        .catch((): RatesOutcome => {
          // The instant of the attempt, not of the catch: a failure is what the delay waits
          // after, and a success never does.
          lastFailure = at;
          return current === undefined
            ? { ok: false }
            : { ok: true, rates: current.rates, stale: true };
        });
      const settled = inflight;
      void settled.finally(() => {
        if (inflight === settled) inflight = undefined;
      });
      return settled;
    },
  };
}
