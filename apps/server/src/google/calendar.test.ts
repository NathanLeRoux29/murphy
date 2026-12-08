import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startFakeGoogle, type FakeGoogle } from '../../test/fakeGoogle.js';
import { startLocalHttpServer } from '../../test/httpServer.js';
import { manualTimers } from '../../test/timers.js';
import type { GoogleAccess } from './access.js';
import {
  createCalendarClient,
  primaryTimeZone,
  type WritableCalendarClient,
  type EventsPeriod,
} from './calendar.js';
import { createGoogleHttp, GOOGLE_TIMEOUT_MS, GoogleError } from './http.js';

describe('the calendar client', () => {
  let fake: FakeGoogle;
  let client: WritableCalendarClient;
  let forgotten: string[];
  let access: GoogleAccess;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    forgotten = [];
    // A new access token at each call: the fake Google knows them all.
    access = {
      accessToken: () => Promise.resolve(fake.issueAccessToken()),
      forget: (token) => void forgotten.push(token),
    };
    client = createCalendarClient({ access, http: createGoogleHttp(), apiUrl: fake.apiUrl });
  });
  afterEach(() => fake.close());

  const listRequests = () =>
    fake.requests.filter((request) => request.url.pathname.endsWith('/calendarList'));

  it('lists the calendars: id, name, primary, right, time zone and color', async () => {
    await expect(client.listCalendars(signal)).resolves.toEqual([
      {
        id: 'proprietaire@exemple.test',
        name: 'proprietaire@exemple.test',
        primary: true,
        accessRole: 'owner',
        timeZone: 'Europe/Paris',
        color: '#039BE5',
      },
      {
        id: 'famille@group.calendar.exemple.test',
        name: 'Famille',
        primary: false,
        accessRole: 'writer',
        timeZone: 'Europe/Paris',
        color: '#9A69C7',
      },
      {
        id: 'anniversaires@group.v.calendar.exemple.test',
        name: 'anniversaires@group.v.calendar.exemple.test',
        primary: false,
        accessRole: 'reader',
        timeZone: 'Europe/Paris',
        color: null,
      },
    ]);
    const [request] = listRequests();
    expect(request?.url.pathname).toBe('/calendar/v3/users/me/calendarList');
    expect(request?.url.searchParams.get('maxResults')).toBe('250');
    expect(request?.headers.authorization).toBe(`Bearer ${fake.accessTokens[0] ?? ''}`);
  });

  it('names a calendar by its id when it has no name, and bounds a long name', async () => {
    fake.calendars = [
      { id: 'sans-nom', summary: '  ', accessRole: 'reader', timeZone: 'UTC' },
      { id: 'long', summary: 'é'.repeat(300), accessRole: 'reader', timeZone: 'UTC' },
    ];
    const calendars = await client.listCalendars(signal);
    // 200 characters at most, the last one an ellipsis.
    expect(calendars.map(({ name }) => name)).toEqual(['sans-nom', `${'é'.repeat(199)}…`]);
  });

  it('leaves out the calendars it cannot read', async () => {
    const server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(
        JSON.stringify({
          items: [
            { id: 'a', summary: 'A', accessRole: 'owner', timeZone: 'UTC' },
            { id: 'b', summary: 'B', accessRole: 'superuser' },
            { summary: 'C', accessRole: 'reader' },
            { id: 'd', summary: 'D', accessRole: 'freeBusyReader' },
          ],
        }),
      );
    });
    try {
      const reading = createCalendarClient({
        access,
        http: createGoogleHttp(),
        apiUrl: server.url,
      });
      await expect(reading.listCalendars(signal)).resolves.toEqual([
        { id: 'a', name: 'A', primary: false, accessRole: 'owner', timeZone: 'UTC', color: null },
        {
          id: 'd',
          name: 'D',
          primary: false,
          accessRole: 'freeBusyReader',
          timeZone: null,
          color: null,
        },
      ]);
    } finally {
      await server.close();
    }
  });

  it('fails as unreadable on an answer without a list', async () => {
    const server = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"items":"aucun"}');
    });
    try {
      const reading = createCalendarClient({
        access,
        http: createGoogleHttp(),
        apiUrl: server.url,
      });
      await expect(reading.listCalendars(signal)).rejects.toMatchObject({ reason: 'unreadable' });
    } finally {
      await server.close();
    }
  });

  it('forgets a refused access token and tries once more with a new one', async () => {
    const refused = 'jeton-refuse';
    let calls = 0;
    access.accessToken = () => {
      calls += 1;
      return Promise.resolve(calls === 1 ? refused : fake.issueAccessToken());
    };
    await expect(client.listCalendars(signal)).resolves.toHaveLength(3);
    expect(forgotten).toEqual([refused]);
    expect(listRequests()).toHaveLength(2);
  });

  it('fails as unavailable when the new token is refused too, without a third try', async () => {
    access.accessToken = () => Promise.resolve('toujours-refuse');
    const error: unknown = await client.listCalendars(signal).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoogleError);
    expect(error).toMatchObject({ reason: 'unavailable' });
    expect(listRequests()).toHaveLength(2);
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toContain(
      'toujours-refuse',
    );
  });

  it('passes on a lost connection, and the signal, to the access tokens', async () => {
    const signals: AbortSignal[] = [];
    access.accessToken = (given) => {
      signals.push(given);
      return Promise.reject(new GoogleError('disconnected'));
    };
    await expect(client.listCalendars(signal)).rejects.toMatchObject({ reason: 'disconnected' });
    expect(signals).toEqual([signal]);
    expect(fake.requests).toEqual([]);
  });

  it('fails on an error answer without trying again', async () => {
    fake.failures.push('error');
    await expect(client.listCalendars(signal)).rejects.toMatchObject({ reason: 'unavailable' });
    expect(forgotten).toEqual([]);
  });
});

describe('primaryTimeZone', () => {
  const calendar = {
    id: 'x',
    name: 'X',
    accessRole: 'owner',
    timeZone: 'UTC',
    color: null,
  } as const;

  it('is the time zone of the primary calendar', () => {
    expect(
      primaryTimeZone([
        { ...calendar, primary: false, timeZone: 'America/New_York' },
        { ...calendar, primary: true, timeZone: 'Europe/Paris' },
      ]),
    ).toBe('Europe/Paris');
  });

  it('is null without a primary calendar, or without its zone', () => {
    expect(primaryTimeZone([{ ...calendar, primary: false }])).toBeNull();
    expect(primaryTimeZone([{ ...calendar, primary: true, timeZone: null }])).toBeNull();
  });
});

describe('listEvents', () => {
  const PERIOD: EventsPeriod = {
    timeMin: '2026-01-15T00:00:00+01:00',
    timeMax: '2026-01-16T00:00:00+01:00',
    timeZone: 'Europe/Paris',
  };
  let fake: FakeGoogle;
  let client: WritableCalendarClient;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    client = createCalendarClient({
      access: {
        accessToken: () => Promise.resolve(fake.issueAccessToken()),
        forget: () => undefined,
      },
      http: createGoogleHttp(),
      apiUrl: fake.apiUrl,
    });
  });
  afterEach(() => fake.close());

  const eventRequests = () =>
    fake.requests.filter((request) => request.url.pathname.includes('/events'));

  it('reads the events of one calendar, asking Google in its parameters', async () => {
    const { events, more } = await client.listEvents('proprietaire@exemple.test', PERIOD, signal);
    expect(more).toBe(false);
    expect(events.map(({ id, summary, status }) => ({ id, summary, status }))).toEqual([
      { id: 'evt-musculation', summary: 'Musculation', status: 'confirmed' },
      { id: 'evt-refusee', summary: 'Repas des voisins', status: 'confirmed' },
      { id: 'evt-instance-1', summary: 'Atelier', status: 'confirmed' },
      { id: 'evt-invitation', summary: 'Réunion de quartier', status: 'confirmed' },
      { id: 'evt-annule', summary: 'Match annulé', status: 'cancelled' },
    ]);
    const [request] = eventRequests();
    expect(request?.url.pathname).toBe('/calendar/v3/calendars/proprietaire%40exemple.test/events');
    expect(Object.fromEntries(request?.url.searchParams ?? new URLSearchParams())).toEqual({
      singleEvents: 'true',
      orderBy: 'startTime',
      maxResults: '250',
      timeZone: 'Europe/Paris',
      timeMin: '2026-01-15T00:00:00+01:00',
      timeMax: '2026-01-16T00:00:00+01:00',
    });
    expect(request?.headers.authorization).toBe(`Bearer ${fake.accessTokens[0] ?? ''}`);
  });

  it('keeps what the tools need of each event, an invitation understood', async () => {
    const { events } = await client.listEvents('proprietaire@exemple.test', PERIOD, signal);
    expect(events).toEqual([
      {
        id: 'evt-musculation',
        status: 'confirmed',
        summary: 'Musculation',
        start: { dateTime: '2026-01-15T09:00:00+01:00' },
        end: { dateTime: '2026-01-15T10:00:00+01:00' },
        location: 'Salle du port',
        description: 'Apporter la serviette.',
      },
      {
        id: 'evt-refusee',
        status: 'confirmed',
        summary: 'Repas des voisins',
        start: { dateTime: '2026-01-15T12:00:00+01:00' },
        end: { dateTime: '2026-01-15T13:00:00+01:00' },
        self: { organizer: false, responseStatus: 'declined' },
      },
      {
        id: 'evt-instance-1',
        status: 'confirmed',
        summary: 'Atelier',
        start: { dateTime: '2026-01-15T14:00:00+01:00' },
        end: { dateTime: '2026-01-15T15:00:00+01:00' },
        recurringEventId: 'serie-atelier',
        originalStartTime: { dateTime: '2026-01-15T14:00:00+01:00' },
      },
      {
        id: 'evt-invitation',
        status: 'confirmed',
        summary: 'Réunion de quartier',
        start: { dateTime: '2026-01-15T18:00:00+01:00' },
        end: { dateTime: '2026-01-15T19:00:00+01:00' },
        self: { organizer: false, responseStatus: 'accepted' },
      },
      {
        id: 'evt-annule',
        status: 'cancelled',
        summary: 'Match annulé',
        start: { dateTime: '2026-01-15T20:00:00+01:00' },
        end: { dateTime: '2026-01-15T21:00:00+01:00' },
      },
    ]);
  });

  it('reads the all-day events with their dates, the end excluded as Google gives it', async () => {
    const { events } = await client.listEvents(
      'proprietaire@exemple.test',
      {
        ...PERIOD,
        timeMax: '2026-01-19T00:00:00+01:00',
      },
      signal,
    );
    const holidays = events.find(({ id }) => id === 'evt-vacances');
    expect(holidays).toMatchObject({
      start: { date: '2026-01-16' },
      end: { date: '2026-01-18' },
    });
  });

  it('leaves out an event that ends exactly when the window opens, as Google does', async () => {
    fake.events.push({
      calendarId: 'proprietaire@exemple.test',
      id: 'evt-frontiere',
      summary: 'Veille de très longue nuit',
      starts: new Date('2026-01-14T23:00:00+01:00'),
      ends: new Date('2026-01-15T00:00:00+01:00'),
    });
    const { events } = await client.listEvents('proprietaire@exemple.test', PERIOD, signal);
    expect(events.some(({ id }) => id === 'evt-frontiere')).toBe(false);
  });

  it('does not read another calendar than the one asked, by its encoded id', async () => {
    const { events: family } = await client.listEvents(
      'famille@group.calendar.exemple.test',
      PERIOD,
      signal,
    );
    expect(family.map(({ id, summary }) => ({ id, summary }))).toEqual([
      { id: 'evt-repas', summary: 'Repas de famille' },
      { id: 'evt-piege', summary: 'Rappel' },
    ]);
    expect(eventRequests()).toHaveLength(1);
  });

  it('leaves out the events it cannot read, keeping the others', async () => {
    fake.events.push(
      {
        calendarId: 'proprietaire@exemple.test',
        summary: 'Sans identifiant',
        starts: new Date(0),
        ends: new Date(0),
      },
      { calendarId: 'proprietaire@exemple.test', id: 'sans-debut', summary: 'Sans début' },
      {
        calendarId: 'proprietaire@exemple.test',
        id: 'evt-valide',
        summary: 'Gardé',
        starts: new Date('2026-01-15T08:00:00+01:00'),
        ends: new Date('2026-01-15T08:30:00+01:00'),
      },
    );
    const { events } = await client.listEvents('proprietaire@exemple.test', PERIOD, signal);
    expect(events.some(({ id }) => id === 'evt-valide')).toBe(true);
    expect(events.some(({ summary }) => summary === 'Sans identifiant')).toBe(false);
    expect(events.some(({ id }) => id === 'sans-debut')).toBe(false);
  });

  it('follows the pages Google names, to the last one', async () => {
    fake.eventsPageSize = 2;
    fake.calendars.push({
      id: 'pagine@exemple.test',
      summary: 'Pagine',
      accessRole: 'owner',
      timeZone: 'Europe/Paris',
    });
    for (let index = 0; index < 5; index += 1) {
      fake.events.push({
        calendarId: 'pagine@exemple.test',
        id: `evt-${String(index)}`,
        summary: `Événement ${String(index)}`,
        starts: new Date(`2026-01-15T0${String(index)}:00:00+01:00`),
        ends: new Date(`2026-01-15T0${String(index)}:30:00+01:00`),
      });
    }
    const { events, more } = await client.listEvents('pagine@exemple.test', PERIOD, signal);
    expect(more).toBe(false);
    expect(events).toHaveLength(5);
    const pages = eventRequests().filter((request) => request.url.pathname.includes('pagine'));
    expect(pages).toHaveLength(3);
    expect(pages[1]?.url.searchParams.get('pageToken')).toBe('2');
    expect(pages[2]?.url.searchParams.get('pageToken')).toBe('4');
  });

  it('says more remain when it stops at its cap, counted on the raw events', async () => {
    fake.eventsPageSize = 100;
    fake.calendars.push({
      id: 'plein@exemple.test',
      summary: 'Plein',
      accessRole: 'owner',
      timeZone: 'Europe/Paris',
    });
    for (let index = 0; index < 320; index += 1) {
      fake.events.push({
        calendarId: 'plein@exemple.test',
        id: `evt-${String(index)}`,
        summary: `Événement ${String(index)}`,
        starts: new Date('2026-01-15T08:00:00+01:00'),
        ends: new Date('2026-01-15T08:30:00+01:00'),
      });
    }
    const { events, more } = await client.listEvents('plein@exemple.test', PERIOD, signal);
    expect(more).toBe(true);
    // Three pages of 100 raw events: more than the cap of 250, fetched whole.
    expect(events).toHaveLength(300);
    const pages = eventRequests().filter((request) => request.url.pathname.includes('plein'));
    expect(pages).toHaveLength(3);
  });

  it('encodes every character of an identifier that needs it, `#` included', async () => {
    fake.calendars.push({
      id: 'addressbook#contacts@group.v.calendar.exemple.test',
      summary: 'Contacts',
      accessRole: 'reader',
      timeZone: 'Europe/Paris',
    });
    fake.events.push({
      calendarId: 'addressbook#contacts@group.v.calendar.exemple.test',
      id: 'evt-anniversaire-contact',
      summary: 'Anniversaire',
      date: '2026-01-15',
      endDate: '2026-01-16',
    });
    const { events } = await client.listEvents(
      'addressbook#contacts@group.v.calendar.exemple.test',
      PERIOD,
      signal,
    );
    expect(events.map(({ id }) => id)).toEqual(['evt-anniversaire-contact']);
    const [request] = eventRequests();
    expect(request?.url.pathname).toBe(
      '/calendar/v3/calendars/addressbook%23contacts%40group.v.calendar.exemple.test/events',
    );
  });

  it('gives up after its delay of ten seconds, answer read included, and not before', async () => {
    const timers = manualTimers();
    const hanging = await startLocalHttpServer(() => undefined);
    try {
      const waiting = createCalendarClient({
        access: {
          accessToken: () => Promise.resolve('jeton-de-test'),
          forget: () => undefined,
        },
        http: createGoogleHttp({ timers }),
        apiUrl: hanging.url,
      });
      let settled: unknown = 'pending';
      const attempt = waiting
        .listEvents('lent@exemple.test', PERIOD, signal)
        .catch((caught: unknown) => caught)
        .then((outcome: unknown) => {
          settled = outcome;
          return outcome;
        });
      await expect.poll(() => hanging.requests.length).toBe(1);
      // Nothing fails before the delay: the answer may still come.
      timers.advance(GOOGLE_TIMEOUT_MS - 1);
      await Promise.resolve();
      expect(settled).toBe('pending');
      timers.advance(1);
      expect(await attempt).toMatchObject({ reason: 'unavailable' });
      expect(timers.pending()).toBe(0);
      expect(GOOGLE_TIMEOUT_MS).toBe(10_000);
    } finally {
      await hanging.close();
    }
  });

  it('refuses a redirect, as on the list of calendars, and sends it nothing', async () => {
    const forwarded = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{"items":[]}');
    });
    const redirecting = await startLocalHttpServer((_req, res) => {
      res.writeHead(302, { location: `${forwarded.url}/calendar/v3/secret` }).end();
    });
    try {
      const reading = createCalendarClient({
        access: {
          accessToken: () => Promise.resolve('jeton-de-test'),
          forget: () => undefined,
        },
        http: createGoogleHttp(),
        apiUrl: redirecting.url,
      });
      await expect(reading.listEvents('loin@exemple.test', PERIOD, signal)).rejects.toMatchObject({
        reason: 'unavailable',
      });
      // The redirect is never followed: the other server received nothing.
      expect(forwarded.requests).toEqual([]);
    } finally {
      await Promise.all([redirecting.close(), forwarded.close()]);
    }
  });

  it('fails as unavailable on an unknown calendar, status 404, without leaking its id in the message', async () => {
    const error: unknown = await client
      .listEvents('inconnu@exemple.test', PERIOD, signal)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoogleError);
    expect(error).toMatchObject({ reason: 'unavailable', status: 404 });
    expect((error as GoogleError).message).not.toContain('inconnu');
  });

  it('fails on an error answer, and passes the abort on', async () => {
    fake.failures.push('error');
    await expect(
      client.listEvents('proprietaire@exemple.test', PERIOD, signal),
    ).rejects.toMatchObject({ reason: 'unavailable' });
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await expect(
      client.listEvents('proprietaire@exemple.test', PERIOD, controller.signal),
    ).rejects.toThrow('stop');
  });
});

describe('the writes of the calendar client', () => {
  const PRIMARY = 'proprietaire@exemple.test';
  const FAMILY = 'famille@group.calendar.exemple.test';
  let fake: FakeGoogle;
  let client: WritableCalendarClient;
  const signal = new AbortController().signal;

  beforeEach(async () => {
    fake = await startFakeGoogle();
    client = createCalendarClient({
      access: {
        accessToken: () => Promise.resolve(fake.issueAccessToken()),
        forget: () => undefined,
      },
      http: createGoogleHttp(),
      apiUrl: fake.apiUrl,
    });
  });
  afterEach(() => fake.close());

  /** The written bodies the fake Google received, in order. */
  const written = () => fake.written;

  it('reads one event, its version and what the writes need of it', async () => {
    const event = await client.getEvent(PRIMARY, 'evt-musculation', signal);
    expect(event).toMatchObject({
      id: 'evt-musculation',
      etag: expect.any(String) as unknown,
      status: 'confirmed',
      summary: 'Musculation',
      start: { dateTime: '2026-01-15T09:00:00+01:00' },
      end: { dateTime: '2026-01-15T10:00:00+01:00' },
      location: 'Salle du port',
    });
    expect(event?.htmlLink).toMatch(/^https:\/\/calendar\.google\.com\//);
    const [request] = fake.requests;
    expect(request?.method).toBe('GET');
    expect(request?.url.pathname).toBe(
      '/calendar/v3/calendars/proprietaire%40exemple.test/events/evt-musculation',
    );
  });

  it('answers undefined for an event that is no longer there, 404 as 410', async () => {
    expect(await client.getEvent(PRIMARY, 'inconnu', signal)).toBeUndefined();
    await client.deleteEvent(PRIMARY, 'evt-vacances', {}, signal);
    expect(await client.getEvent(PRIMARY, 'evt-vacances', signal)).toBeUndefined();
    expect(fake.requests.filter(({ method }) => method === 'GET')).toHaveLength(2);
  });

  it('reads a series with its rules, and an instance with the id of its series', async () => {
    fake.events.push(
      {
        calendarId: PRIMARY,
        id: 'serie-reunion',
        summary: 'Réunion',
        starts: new Date('2026-01-05T11:00:00+01:00'),
        ends: new Date('2026-01-05T12:00:00+01:00'),
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'],
      },
      {
        calendarId: PRIMARY,
        id: 'serie-reunion_20260112T100000Z',
        summary: 'Réunion',
        starts: new Date('2026-01-12T11:00:00+01:00'),
        ends: new Date('2026-01-12T12:00:00+01:00'),
        recurringEventId: 'serie-reunion',
      },
    );
    const series = await client.getEvent(PRIMARY, 'serie-reunion', signal);
    expect(series?.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO']);
    const instance = await client.getEvent(PRIMARY, 'serie-reunion_20260112T100000Z', signal);
    expect(instance?.recurringEventId).toBe('serie-reunion');
    // The series never comes in the listings of events, as `singleEvents` asks: instances alone.
    const { events } = await client.listEvents(
      PRIMARY,
      {
        timeMin: '2026-01-01T00:00:00+01:00',
        timeMax: '2026-01-31T00:00:00+01:00',
        timeZone: 'Europe/Paris',
      },
      signal,
    );
    expect(events.some(({ id }) => id === 'serie-reunion')).toBe(false);
    expect(events.some(({ id }) => id === 'serie-reunion_20260112T100000Z')).toBe(true);
  });

  it('creates an event, with the identifier the server chose and no forbidden field', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        id: 'a'.repeat(32),
        summary: 'Nouveau rendez-vous',
        start: { dateTime: '2026-01-15T14:30:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-01-15T15:30:00', timeZone: 'Europe/Paris' },
        location: 'À la maison',
        description: 'Le texte.',
      },
      signal,
    );
    expect(created.id).toBe('a'.repeat(32));
    expect(created.etag).toBeTruthy();
    expect(created.htmlLink).toMatch(/^https:\/\/calendar\.google\.com\//);
    const [request] = fake.requests.filter(({ method }) => method === 'POST');
    expect(request?.url.pathname).toBe('/calendar/v3/calendars/proprietaire%40exemple.test/events');
    expect(request?.url.searchParams.get('sendUpdates')).toBe('none');
    // Nothing of a reminder, a guest or a visio is ever sent: the defaults of the calendar hold.
    expect(written()[0]).toEqual({
      id: 'a'.repeat(32),
      summary: 'Nouveau rendez-vous',
      start: { dateTime: '2026-01-15T14:30:00', timeZone: 'Europe/Paris' },
      end: { dateTime: '2026-01-15T15:30:00', timeZone: 'Europe/Paris' },
      location: 'À la maison',
      description: 'Le texte.',
    });
  });

  it('creates an all-day event with its dates, the end excluded', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Absence',
        start: { date: '2026-01-16' },
        end: { date: '2026-01-17' },
      },
      signal,
    );
    expect(created.start).toEqual({ date: '2026-01-16' });
    expect(created.end).toEqual({ date: '2026-01-17' });
  });

  it('fails on an identifier already taken, the 409 standing', async () => {
    await expect(
      client.insertEvent(
        PRIMARY,
        {
          id: 'evt-musculation',
          summary: 'Doublon',
          start: { dateTime: '2026-01-15T14:30:00', timeZone: 'Europe/Paris' },
          end: { dateTime: '2026-01-15T15:30:00', timeZone: 'Europe/Paris' },
        },
        signal,
      ),
    ).rejects.toMatchObject({ status: 409 });
    // The refused creation wrote nothing: the calendar holds the event it already held.
    expect(fake.events.filter(({ summary }) => summary === 'Doublon')).toHaveLength(0);
    expect(fake.events.filter(({ id }) => id === 'evt-musculation')).toHaveLength(1);
  });

  it('patches the fields given, with the version read, and refuses a 412 without writing', async () => {
    const before = await client.getEvent(PRIMARY, 'evt-musculation', signal);
    const patched = await client.patchEvent(
      PRIMARY,
      'evt-musculation',
      { summary: 'Musculation déplacée', location: '' },
      { ifMatch: before?.etag ?? '' },
      signal,
    );
    expect(patched.summary).toBe('Musculation déplacée');
    expect(patched.location).toBeUndefined();
    expect(patched.etag).not.toBe(before?.etag);
    const [request] = fake.requests.filter(({ method }) => method === 'PATCH');
    expect(request?.headers['if-match']).toBe(before?.etag);
    expect(request?.url.searchParams.get('sendUpdates')).toBe('none');

    await expect(
      client.patchEvent(
        PRIMARY,
        'evt-musculation',
        { summary: 'Écrasé' },
        { ifMatch: before?.etag ?? '' },
        signal,
      ),
    ).rejects.toMatchObject({ status: 412 });
    // Nothing was written by the refused patch.
    expect((await client.getEvent(PRIMARY, 'evt-musculation', signal))?.summary).toBe(
      'Musculation déplacée',
    );
  });

  it('expands the occurrences of a series, its COUNT, EXDATE and RDATE applied', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Série de test',
        start: { dateTime: '2026-12-01T10:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-12-01T11:00', timeZone: 'Europe/Paris' },
        recurrence: [
          'RRULE:FREQ=DAILY;COUNT=3',
          'EXDATE;TZID=Europe/Paris:20261202T100000',
          'RDATE;TZID=Europe/Paris:20261205T100000',
        ],
      },
      signal,
    );
    const instances = await client.instances(PRIMARY, created.id, {}, signal);
    // Three occurrences: the rule brought December 1, 2 and 3, the EXDATE took the 2nd out, the
    // RDATE added the 5th.
    expect(instances.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-12-01T09:00:00.000Z',
      '2026-12-03T09:00:00.000Z',
      '2026-12-05T09:00:00.000Z',
    ]);
    expect(instances.events.every(({ recurringEventId }) => recurringEventId === created.id)).toBe(
      true,
    );
  });

  it('answers the instances the UNTIL of a cut leaves, and the deleted ones when asked', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Série coupée',
        start: { dateTime: '2026-12-01T10:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-12-01T11:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=DAILY;COUNT=4'],
      },
      signal,
    );
    const id = created.id;
    // The second occurrence is deleted, « only this one ».
    await client.deleteEvent(PRIMARY, `${id}_20261202T090000Z`, {}, signal);
    const kept = await client.instances(PRIMARY, id, {}, signal);
    expect(kept.events.map(({ status }) => status)).toEqual([
      'confirmed',
      'confirmed',
      'confirmed',
    ]);
    const every = await client.instances(PRIMARY, id, { showDeleted: true }, signal);
    expect(every.events.map(({ status }) => status)).toEqual([
      'confirmed',
      'cancelled',
      'confirmed',
      'confirmed',
    ]);
    // The cut: the series ends before the third of January, the instances follow.
    const before = await client.getEvent(PRIMARY, id, signal);
    await client.patchEvent(
      PRIMARY,
      id,
      { recurrence: ['RRULE:FREQ=DAILY;UNTIL=20261203T225959Z'] },
      { ifMatch: before?.etag ?? '' },
      signal,
    );
    const after = await client.instances(PRIMARY, id, { showDeleted: true }, signal);
    // The deleted one came without any time of its own: the start the rule gave it stands for
    // it, and it is never lost.
    expect(after.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-12-01T09:00:00.000Z',
      '2026-12-02T09:00:00.000Z',
      '2026-12-03T09:00:00.000Z',
    ]);
  });

  it('sends the rules of a series a change brings, in the body Google reads', async () => {
    const before = await client.getEvent(PRIMARY, 'serie-atelier', signal);
    await client.patchEvent(
      PRIMARY,
      'serie-atelier',
      { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20260115T125959Z'] },
      { ifMatch: before?.etag ?? '' },
      signal,
    );
    expect(fake.written.at(-1)).toEqual({
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20260115T125959Z'],
    });
    // The fake applied it, as Google would: the series now ends there.
    const after = await client.getEvent(PRIMARY, 'serie-atelier', signal);
    expect(after?.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TH;UNTIL=20260115T125959Z']);
  });

  it('cuts a series of ten at its sixth, and the instances follow', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Atelier de série',
        start: { dateTime: '2026-10-27T14:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-10-27T15:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;COUNT=10'],
      },
      signal,
    );
    const id = created.id;
    // The cut stands just before the sixth occurrence (December 1).
    const before = await client.getEvent(PRIMARY, id, signal);
    await client.patchEvent(
      PRIMARY,
      id,
      { recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261201T125959Z'] },
      { ifMatch: before?.etag ?? '' },
      signal,
    );
    const after = await client.instances(PRIMARY, id, {}, signal);
    expect(after.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-10-27T13:00:00.000Z',
      '2026-11-03T13:00:00.000Z',
      '2026-11-10T13:00:00.000Z',
      '2026-11-17T13:00:00.000Z',
      '2026-11-24T13:00:00.000Z',
    ]);
  });

  it('counts an RDATE at an hour the rule brings once, not twice', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Série avec un ajout',
        start: { dateTime: '2026-12-01T10:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-12-01T11:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU', 'RDATE;TZID=Europe/Paris:20261208T100000'],
      },
      signal,
    );
    const after = await client.instances(
      PRIMARY,
      created.id,
      { timeMax: '2027-01-01T00:00:00Z' },
      signal,
    );
    // December 8 is a Tuesday the rule already brings: the RDATE adds nothing twice.
    expect(after.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-12-01T09:00:00.000Z',
      '2026-12-08T09:00:00.000Z',
      '2026-12-15T09:00:00.000Z',
      '2026-12-22T09:00:00.000Z',
      '2026-12-29T09:00:00.000Z',
    ]);
  });

  it('follows the pages of four hundred occurrences, and says when a read is cut at 730', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Longue série',
        start: { dateTime: '2026-01-05T10:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-01-05T11:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=DAILY;COUNT=400'],
      },
      signal,
    );
    const whole = await client.instances(PRIMARY, created.id, {}, signal);
    expect(whole.events).toHaveLength(400);
    expect(whole.more).toBe(false);
    // From the three hundredth on, one page is enough and the last occurrence is the true one.
    const tail = await client.instances(
      PRIMARY,
      created.id,
      { timeMin: '2026-11-30T08:59:59Z' },
      signal,
    );
    expect(tail.events).toHaveLength(71);
    expect(tail.events.at(-1)?.start.dateTime).toBe('2027-02-08T09:00:00.000Z');
    // More occurrences than the cap: the read says so, rather than letting a bound be computed.
    const endless = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Série sans fin longue',
        start: { dateTime: '2026-01-05T10:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-01-05T11:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=DAILY'],
      },
      signal,
    );
    const cut = await client.instances(PRIMARY, endless.id, {}, signal);
    expect(cut.events).toHaveLength(730);
    expect(cut.more).toBe(true);
  });

  it('expands a monthly series from its first occurrence on, the day of the month kept', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Loyer',
        start: { dateTime: '2027-01-15T14:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2027-01-15T15:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=MONTHLY;BYMONTHDAY=15;COUNT=3'],
      },
      signal,
    );
    const instances = await client.instances(PRIMARY, created.id, {}, signal);
    expect(instances.events.map(({ start }) => start.dateTime)).toEqual([
      '2027-01-15T13:00:00.000Z',
      '2027-02-15T13:00:00.000Z',
      '2027-03-15T13:00:00.000Z',
    ]);
  });

  it('reads an hour that does not exist after the change of clock, as Google does', async () => {
    // A series at 02 h 30: the night the clocks move forward, the hour does not exist and
    // Google reads it 03 h 30, the shift the change carries applied.
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Nuit',
        start: { dateTime: '2027-03-21T02:30', timeZone: 'Europe/Paris' },
        end: { dateTime: '2027-03-21T03:30', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=SU;COUNT=3'],
      },
      signal,
    );
    const after = await client.instances(PRIMARY, created.id, {}, signal);
    expect(after.events.map(({ start }) => start.dateTime)).toEqual([
      '2027-03-21T01:30:00.000Z',
      '2027-03-28T01:30:00.000Z',
      '2027-04-04T00:30:00.000Z',
    ]);
  });

  it('expands nothing for a rule whose frequency it does not know', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Étrange',
        start: { dateTime: '2027-01-05T10:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2027-01-05T11:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=WEIRD;COUNT=2'],
      },
      signal,
    );
    const after = await client.instances(PRIMARY, created.id, {}, signal);
    expect(after.events).toEqual([]);
  });

  it('says more when a COUNT series holds more occurrences than the cap reads, pages gone through', async () => {
    // Between 731 and 750 occurrences, the last page holds the end of the series without a page
    // after it: the cap of 730 cut it all the same, and the read must say so.
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Série longue juste au-delà',
        start: { dateTime: '2026-01-05T10:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-01-05T11:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=DAILY;COUNT=732'],
      },
      signal,
    );
    const cut = await client.instances(PRIMARY, created.id, {}, signal);
    expect(cut.events).toHaveLength(730);
    expect(cut.more).toBe(true);
  });

  it('keeps the time zone an event gives its times, the series and its instances alike', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Série de New York',
        start: { dateTime: '2026-01-05T09:00', timeZone: 'America/New_York' },
        end: { dateTime: '2026-01-05T10:00', timeZone: 'America/New_York' },
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO;COUNT=3'],
      },
      signal,
    );
    const read = await client.getEvent(PRIMARY, created.id, signal);
    expect(read?.start).toEqual({
      dateTime: '2026-01-05T09:00:00-05:00',
      timeZone: 'America/New_York',
    });
    expect(read?.end).toEqual({
      dateTime: '2026-01-05T10:00:00-05:00',
      timeZone: 'America/New_York',
    });
    const instances = await client.instances(PRIMARY, created.id, {}, signal);
    expect(instances.events[0]?.start).toEqual({
      dateTime: expect.any(String) as unknown,
      timeZone: 'America/New_York',
    });
  });

  it('keeps the hour local when the clocks change, as Google does', async () => {
    const created = await client.insertEvent(
      PRIMARY,
      {
        summary: 'Série à travers l’heure d’été',
        start: { dateTime: '2026-03-27T09:00', timeZone: 'Europe/Paris' },
        end: { dateTime: '2026-03-27T10:00', timeZone: 'Europe/Paris' },
        recurrence: ['RRULE:FREQ=DAILY;COUNT=4'],
      },
      signal,
    );
    const after = await client.instances(PRIMARY, created.id, {}, signal);
    // The clocks change in the night of March 28 to 29: nine o'clock stays nine o'clock.
    expect(after.events.map(({ start }) => start.dateTime)).toEqual([
      '2026-03-27T08:00:00.000Z',
      '2026-03-28T08:00:00.000Z',
      '2026-03-29T07:00:00.000Z',
      '2026-03-30T07:00:00.000Z',
    ]);
  });

  it('deletes an event with its version, then answers 410, as 404 for one it never held', async () => {
    const before = await client.getEvent(PRIMARY, 'evt-vacances', signal);
    await expect(
      client.deleteEvent(PRIMARY, 'evt-vacances', { ifMatch: before?.etag ?? '' }, signal),
    ).resolves.toBeUndefined();
    const [request] = fake.requests.filter(({ method }) => method === 'DELETE');
    expect(request?.headers['if-match']).toBe(before?.etag);
    expect(request?.url.searchParams.get('sendUpdates')).toBe('none');
    await expect(client.deleteEvent(PRIMARY, 'evt-vacances', {}, signal)).rejects.toMatchObject({
      status: 410,
    });
    await expect(client.deleteEvent(PRIMARY, 'evt-inconnu', {}, signal)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('moves an event to another calendar, after rereading its version', async () => {
    const before = await client.getEvent(PRIMARY, 'evt-musculation', signal);
    const moved = await client.moveEvent(
      PRIMARY,
      'evt-musculation',
      FAMILY,
      { ifMatch: before?.etag ?? '' },
      signal,
    );
    expect(moved.id).toBe('evt-musculation');
    // The event now sits in the destination calendar, its identifier kept.
    expect(await client.getEvent(FAMILY, 'evt-musculation', signal)).toBeTruthy();
    expect(await client.getEvent(PRIMARY, 'evt-musculation', signal)).toBeUndefined();

    // A version read before another change: the move refuses, without moving anything.
    fake.events.push({
      calendarId: PRIMARY,
      id: 'evt-a-deplacer',
      summary: 'À déplacer',
      starts: new Date('2026-01-15T16:00:00+01:00'),
      ends: new Date('2026-01-15T17:00:00+01:00'),
    });
    const stale = await client.getEvent(PRIMARY, 'evt-a-deplacer', signal);
    await client.patchEvent(
      PRIMARY,
      'evt-a-deplacer',
      { summary: 'Changé ailleurs' },
      { ifMatch: stale?.etag ?? '' },
      signal,
    );
    await expect(
      client.moveEvent(PRIMARY, 'evt-a-deplacer', FAMILY, { ifMatch: stale?.etag ?? '' }, signal),
    ).rejects.toMatchObject({ status: 412 });
    expect(await client.getEvent(PRIMARY, 'evt-a-deplacer', signal)).toBeTruthy();
  });

  it('lists the occurrences of a series over a window, each with the id of its series', async () => {
    fake.events.push(
      {
        calendarId: PRIMARY,
        id: 'serie-reunion',
        summary: 'Réunion',
        starts: new Date('2026-01-05T11:00:00+01:00'),
        ends: new Date('2026-01-05T12:00:00+01:00'),
        recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO'],
      },
      {
        calendarId: PRIMARY,
        id: 'serie-reunion_20260105T100000Z',
        summary: 'Réunion',
        starts: new Date('2026-01-05T11:00:00+01:00'),
        ends: new Date('2026-01-05T12:00:00+01:00'),
        recurringEventId: 'serie-reunion',
      },
      {
        calendarId: PRIMARY,
        id: 'serie-reunion_20260112T100000Z',
        summary: 'Réunion',
        starts: new Date('2026-01-12T11:00:00+01:00'),
        ends: new Date('2026-01-12T12:00:00+01:00'),
        recurringEventId: 'serie-reunion',
      },
      {
        calendarId: PRIMARY,
        id: 'serie-reunion_20260119T100000Z',
        summary: 'Réunion',
        starts: new Date('2026-01-19T11:00:00+01:00'),
        ends: new Date('2026-01-19T12:00:00+01:00'),
        recurringEventId: 'serie-reunion',
      },
    );
    const instances = await client.instances(
      PRIMARY,
      'serie-reunion',
      {
        timeMin: '2026-01-10T00:00:00+01:00',
        timeMax: '2026-01-20T00:00:00+01:00',
      },
      signal,
    );
    expect(instances.events.map(({ id }) => id)).toEqual([
      'serie-reunion_20260112T100000Z',
      'serie-reunion_20260119T100000Z',
    ]);
    expect(
      instances.events.every(({ recurringEventId }) => recurringEventId === 'serie-reunion'),
    ).toBe(true);
  });

  it('refuses a redirect on a write too, and sends it nothing', async () => {
    const forwarded = await startLocalHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
    const redirecting = await startLocalHttpServer((_req, res) => {
      res.writeHead(302, { location: `${forwarded.url}/events` }).end();
    });
    try {
      const reading = createCalendarClient({
        access: {
          accessToken: () => Promise.resolve('jeton-de-test'),
          forget: () => undefined,
        },
        http: createGoogleHttp(),
        apiUrl: redirecting.url,
      });
      await expect(
        reading.insertEvent(
          PRIMARY,
          {
            summary: 'Nouveau',
            start: { dateTime: '2026-01-15T14:30:00', timeZone: 'Europe/Paris' },
            end: { dateTime: '2026-01-15T15:30:00', timeZone: 'Europe/Paris' },
          },
          signal,
        ),
      ).rejects.toMatchObject({ reason: 'unavailable' });
      expect(forwarded.requests).toEqual([]);
    } finally {
      await Promise.all([redirecting.close(), forwarded.close()]);
    }
  });
});
