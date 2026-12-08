import type { ServerResponse } from 'node:http';
import { describe, expect, it, onTestFinished } from 'vitest';

import { closedPortUrl } from '../../test/fakeLlm.js';
import { startLocalHttpServer } from '../../test/httpServer.js';
import { manualTimers } from '../../test/timers.js';
import {
  createCurrencyRatesService,
  createEcbRatesReader,
  ECB_RATES_URL,
  MAX_CURRENCIES,
  MAX_RATES_BYTES,
  parseEcbRates,
  RATES_RETRY_MS,
  RATES_TIMEOUT_MS,
  type RatesOutcome,
} from './currencyRates.js';

/**
 * The daily file of the European Central Bank, as it publishes it: an envelope, one date, and one
 * entry per currency, the rate of one EUR in it. The quotes are single, as in the real file.
 */
const ECB_FILE = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/21/2005">
<gesmes:subject>Reference rates</gesmes:subject>
<gesmes:Sender><gesmes:name>European Central Bank</gesmes:name></gesmes:Sender>
<Cube>
<Cube time='2026-12-04'>
<Cube currency='USD' rate='1.25'/>
<Cube currency='JPY' rate='150'/>
<Cube currency='GBP' rate='0.5'/>
</Cube>
</Cube>
</gesmes:Envelope>`;

describe('parseEcbRates', () => {
  it('reads the date and the rates of the file, EUR added as the base', () => {
    expect(parseEcbRates(ECB_FILE)).toEqual({
      date: '2026-12-04',
      rates: { EUR: '1', USD: '1.25', JPY: '150', GBP: '0.5' },
    });
  });

  it('accepts double quotes as well', () => {
    expect(parseEcbRates(ECB_FILE.replaceAll("'", '"'))).toEqual({
      date: '2026-12-04',
      rates: { EUR: '1', USD: '1.25', JPY: '150', GBP: '0.5' },
    });
  });

  it('refuses a file without any date', () => {
    expect(() => parseEcbRates('<Cube><Cube currency="USD" rate="1.25"/></Cube>')).toThrow();
  });

  it('refuses a date that is not a calendar day', () => {
    const dated = (time: string): string => ECB_FILE.replaceAll('2026-12-04', time);
    expect(() => parseEcbRates(dated('2026-13-04'))).toThrow();
    expect(() => parseEcbRates(dated('2026-02-30'))).toThrow();
    expect(() => parseEcbRates(dated('not-a-date'))).toThrow();
  });

  it.each(['1.08.32', '1,25', 'abc', '', '-1', '1e3'])(
    'refuses a rate that is not a plain positive decimal: %s',
    (rate) => {
      expect(() => parseEcbRates(ECB_FILE.replace("'1.25'", `'${rate}'`))).toThrow();
    },
  );

  it('refuses a currency that is not three capital letters', () => {
    expect(() => parseEcbRates(ECB_FILE.replace("'USD'", "'US$'"))).toThrow();
    expect(() => parseEcbRates(ECB_FILE.replace("'USD'", "'usd'"))).toThrow();
  });

  it('refuses a duplicate currency', () => {
    const doubled = ECB_FILE.replace(
      "<Cube currency='GBP' rate='0.5'/>",
      "<Cube currency='USD' rate='2'/><Cube currency='GBP' rate='0.5'/>",
    );
    expect(() => parseEcbRates(doubled)).toThrow();
  });

  it('refuses more currencies than the limit', () => {
    const entries = Array.from(
      { length: MAX_CURRENCIES + 1 },
      (_, index) =>
        `<Cube currency='A${String(Math.floor(index / 10) % 10)}${String(index % 10)}' rate='1'/>`,
    ).join('\n');
    const full = ECB_FILE.replace(
      /<Cube currency='USD' rate='1\.25'\/>\n<Cube currency='JPY' rate='150'\/>\n<Cube currency='GBP' rate='0\.5'\/>/,
      entries,
    );
    expect(() => parseEcbRates(full)).toThrow();
  });

  it('refuses a file that carries an entity reference', () => {
    expect(() => parseEcbRates(`${ECB_FILE}&amp;`)).toThrow();
  });

  it('refuses a file that carries a second date', () => {
    const twice = ECB_FILE.replace(
      "<Cube currency='GBP' rate='0.5'/>",
      "<Cube time='2026-12-03'/><Cube currency='GBP' rate='0.5'/>",
    );
    expect(() => parseEcbRates(twice)).toThrow();
  });

  it('accepts attributes it does not read on the entries', () => {
    const extra = ECB_FILE.replace(
      "<Cube currency='USD' rate='1.25'/>",
      "<Cube currency='USD' rate='1.25' source='bank'/>",
    );
    expect(parseEcbRates(extra)).toEqual({
      date: '2026-12-04',
      rates: { EUR: '1', USD: '1.25', JPY: '150', GBP: '0.5' },
    });
  });

  it('refuses a file without any rate', () => {
    expect(() =>
      parseEcbRates('<?xml version="1.0"?><Cube><Cube time="2026-12-04"></Cube></Cube>'),
    ).toThrow();
  });

  it('refuses a currency named without its rate, and the other way around', () => {
    expect(() => parseEcbRates(ECB_FILE.replace(" rate='1.25'", ''))).toThrow();
    expect(() =>
      parseEcbRates(ECB_FILE.replace("<Cube currency='USD' rate='1.25'/>", "<Cube rate='1.25'/>")),
    ).toThrow();
  });

  it('reads the rate attribute, not one that merely holds the word', () => {
    const tricky = ECB_FILE.replace(
      "<Cube currency='USD' rate='1.25'/>",
      "<Cube currency='USD' exchangerate='3' rate='1.25'/>",
    );
    expect(parseEcbRates(tricky)).toMatchObject({ rates: { USD: '1.25' } });
  });

  it('refuses a rate that is too long, and one that is out of range', () => {
    expect(() => parseEcbRates(ECB_FILE.replace("'1.25'", `'${'1'.repeat(21)}'`))).toThrow();
    expect(() => parseEcbRates(ECB_FILE.replace("'1.25'", "'99999999'"))).toThrow();
    // Small and precise, but within the range and the length: read as is.
    expect(parseEcbRates(ECB_FILE.replace("'1.25'", "'0.0000001'"))).toMatchObject({
      rates: { USD: '0.0000001' },
    });
  });

  it('ignores what an XML comment holds', () => {
    const commented = ECB_FILE.replace(
      "<Cube currency='USD' rate='1.25'/>",
      "<!-- <Cube time='1999-01-01'> <Cube currency='USD' rate='999'/> -->" +
        " <Cube currency='USD' rate='1.25'/>",
    );
    expect(parseEcbRates(commented)).toEqual({
      date: '2026-12-04',
      rates: { EUR: '1', USD: '1.25', JPY: '150', GBP: '0.5' },
    });
  });

  it('refuses a comment that never ends', () => {
    expect(() => parseEcbRates(`${ECB_FILE}<!--`)).toThrow();
  });

  it('refuses a comment that opens another one inside itself', () => {
    expect(() => parseEcbRates(`${ECB_FILE}<!-- a <!-- b -->`)).toThrow();
  });

  it('answers quickly on a hostile file of the largest size', () => {
    // Openings of tags without any end. The reader stops at MAX_RATES_BYTES, but the parser
    // stays linear whatever it is handed: four times that size, openings without end would
    // cost whole seconds to an unbounded scan, and a few milliseconds to a bounded one.
    const size = 4 * MAX_RATES_BYTES;
    const openings = '<Cube '.repeat(Math.floor((size - ECB_FILE.length) / 6) + 1);
    const hostile = `${ECB_FILE}${openings}`;
    expect(hostile.length).toBeGreaterThan(size);
    const start = performance.now();
    expect(parseEcbRates(hostile)).toMatchObject({ date: '2026-12-04' });
    expect(performance.now() - start).toBeLessThan(100);
  });
});

/** The state of a fake bank: the file it answers, or the error it throws. */
interface FakeBank {
  file: string | Error;
}

/** A service over a fake bank, its clock at `nowMs`, counting its reads. */
function serviceOver(bank: FakeBank, now: () => number = () => 0) {
  let reads = 0;
  const service = createCurrencyRatesService({
    read: () => {
      reads += 1;
      return typeof bank.file === 'string' ? Promise.resolve(bank.file) : Promise.reject(bank.file);
    },
    now,
  });
  return { service, reads: () => reads };
}

describe('createCurrencyRatesService', () => {
  it('reads the file on the first call, and gives the parsed rates', async () => {
    const { service, reads } = serviceOver({ file: ECB_FILE });
    const outcome: RatesOutcome = await service.rates();
    expect(outcome).toEqual({
      ok: true,
      stale: false,
      rates: { date: '2026-12-04', rates: { EUR: '1', USD: '1.25', JPY: '150', GBP: '0.5' } },
    });
    expect(reads()).toBe(1);
  });

  it('reads at most once a day: the calls of the same day reuse the rates', async () => {
    let nowMs = 0;
    const { service, reads } = serviceOver({ file: ECB_FILE }, () => nowMs);
    await service.rates();
    await service.rates();
    nowMs += 12 * 60 * 60 * 1000;
    await service.rates();
    expect(reads()).toBe(1);
  });

  it('reads again the next day', async () => {
    let nowMs = 0;
    const { service, reads } = serviceOver({ file: ECB_FILE }, () => nowMs);
    await service.rates();
    nowMs += 24 * 60 * 60 * 1000;
    await service.rates();
    expect(reads()).toBe(2);
  });

  it('reads again just after midnight, the rates of the evening staying fresh', async () => {
    // A read at 23:55, a call at 00:01: the delay after a failure has nothing to do here, the
    // rates of the evening are one day old at most.
    const evening = new Date(2026, 11, 4, 23, 55).getTime();
    const afterMidnight = new Date(2026, 11, 5, 0, 1).getTime();
    let nowMs = evening;
    const { service, reads } = serviceOver({ file: ECB_FILE }, () => nowMs);
    await expect(service.rates()).resolves.toMatchObject({ ok: true, stale: false });
    nowMs = afterMidnight;
    await expect(service.rates()).resolves.toMatchObject({ ok: true, stale: false });
    expect(reads()).toBe(2);
  });

  it('treats a clock that went backwards as a delay long past', async () => {
    let nowMs = 2 * 60 * 60 * 1000;
    const bank: FakeBank = { file: new Error('down') };
    const { service, reads } = serviceOver(bank, () => nowMs);
    await expect(service.rates()).resolves.toMatchObject({ ok: false });
    nowMs = 0; // Before the failure, as a clock that was corrected would be.
    bank.file = ECB_FILE;
    await expect(service.rates()).resolves.toMatchObject({ ok: true, stale: false });
    expect(reads()).toBe(2);
  });

  it('answers the last known rates, stale, when the read fails', async () => {
    let nowMs = 0;
    const bank: FakeBank = { file: ECB_FILE };
    const { service } = serviceOver(bank, () => nowMs);
    await expect(service.rates()).resolves.toMatchObject({ ok: true, stale: false });
    bank.file = new Error('the bank is down');
    nowMs += 24 * 60 * 60 * 1000;
    await expect(service.rates()).resolves.toEqual({
      ok: true,
      stale: true,
      rates: { date: '2026-12-04', rates: { EUR: '1', USD: '1.25', JPY: '150', GBP: '0.5' } },
    });
  });

  it('does not read again within the retry delay after a failure', async () => {
    let nowMs = 0;
    const { service, reads } = serviceOver({ file: new Error('down') }, () => nowMs);
    await expect(service.rates()).resolves.toMatchObject({ ok: false });
    await expect(service.rates()).resolves.toMatchObject({ ok: false });
    expect(reads()).toBe(1);
    nowMs += 60 * 1000;
    await expect(service.rates()).resolves.toMatchObject({ ok: false });
    expect(reads()).toBe(1);
  });

  it('reads again after the retry delay, and stops for the day once it succeeds', async () => {
    let nowMs = 0;
    const bank: FakeBank = { file: new Error('down') };
    const { service, reads } = serviceOver(bank, () => nowMs);
    await expect(service.rates()).resolves.toMatchObject({ ok: false });
    nowMs += RATES_RETRY_MS + 60 * 1000;
    bank.file = ECB_FILE;
    await expect(service.rates()).resolves.toMatchObject({ ok: true, stale: false });
    // Still the first day: the successful read ends the attempts of the day.
    await expect(service.rates()).resolves.toMatchObject({ ok: true, stale: false });
    expect(reads()).toBe(2);
  });

  it('shares one read between simultaneous calls', async () => {
    const { service, reads } = serviceOver({ file: ECB_FILE });
    const [first, second] = await Promise.all([service.rates(), service.rates()]);
    expect(first).toMatchObject({ ok: true, stale: false });
    expect(second).toEqual(first);
    expect(reads()).toBe(1);
  });

  it('treats an unreadable file like a failure of the bank', async () => {
    const { service } = serviceOver({ file: 'this is not the file' });
    await expect(service.rates()).resolves.toMatchObject({ ok: false });
  });

  it('answers the last known rates, stale, when the file is unreadable', async () => {
    let nowMs = 0;
    const bank: FakeBank = { file: ECB_FILE };
    const { service } = serviceOver(bank, () => nowMs);
    await service.rates();
    bank.file = 'this is not the file';
    nowMs += 24 * 60 * 60 * 1000;
    await expect(service.rates()).resolves.toMatchObject({ ok: true, stale: true });
  });
});

describe('createEcbRatesReader', () => {
  /** A local server answering as `handle` says: the fake bank. Closed after the test. */
  async function bankOf(handle: (res: ServerResponse) => void) {
    const bank = await startLocalHttpServer((_req, res) => {
      handle(res);
    });
    onTestFinished(async () => {
      await bank.close();
    });
    return bank;
  }

  it('carries the public address of the daily file, and nothing from the configuration', () => {
    expect(ECB_RATES_URL).toBe('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml');
  });

  it('fetches the file and gives its text', async () => {
    const bank = await bankOf((res) => {
      res.writeHead(200, { 'content-type': 'text/xml' }).end(ECB_FILE);
    });
    const reader = createEcbRatesReader({ url: bank.url });
    await expect(reader()).resolves.toBe(ECB_FILE);
  });

  it('sends nothing but the address: no credential, no cookie, no custom header', async () => {
    const bank = await bankOf((res) => {
      res.writeHead(200, { 'content-type': 'text/xml' }).end(ECB_FILE);
    });
    const reader = createEcbRatesReader({ url: bank.url });
    await reader();
    expect(bank.requests).toHaveLength(1);
    const headers = bank.requests[0]?.headers ?? {};
    expect(headers.authorization).toBeUndefined();
    expect(headers.cookie).toBeUndefined();
    expect(bank.requests[0]?.method).toBe('GET');
  });

  it('fails on a status other than 2xx', async () => {
    const bank = await bankOf((res) => {
      res.writeHead(404).end();
    });
    const reader = createEcbRatesReader({ url: bank.url });
    await expect(reader()).rejects.toThrow();
  });

  it('fails on a redirect instead of following it', async () => {
    const bank = await bankOf((res) => {
      res.writeHead(302, { location: '/elsewhere' }).end();
    });
    const reader = createEcbRatesReader({ url: bank.url });
    await expect(reader()).rejects.toThrow();
  });

  it('fails when the answer is larger than the limit', async () => {
    const bank = await bankOf((res) => {
      res.writeHead(200, { 'content-type': 'text/xml' });
      res.write('a'.repeat(MAX_RATES_BYTES + 1));
      res.end();
    });
    const reader = createEcbRatesReader({ url: bank.url });
    await expect(reader()).rejects.toThrow();
  });

  it('fails when the answer never comes, at the deadline', async () => {
    const timers = manualTimers();
    const bank = await bankOf(() => {
      // The answer never comes: the deadline ends the read.
    });
    const reader = createEcbRatesReader({ url: bank.url, timers });
    const pending = reader();
    await expect(Promise.race([pending, Promise.resolve('still waiting')])).resolves.toBe(
      'still waiting',
    );
    timers.advance(RATES_TIMEOUT_MS);
    await expect(pending).rejects.toThrow();
    expect(timers.pending()).toBe(0);
  });

  it('fails when nothing listens at the address', async () => {
    const reader = createEcbRatesReader({ url: await closedPortUrl() });
    await expect(reader()).rejects.toThrow();
  });
});
