import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { actionApi, api, currentSettings, memoryApi, streamDeps } from '../../src/api';
import { clientInfoOf } from '../../src/api/clientInfo';
import { ApiError } from '../../src/api/errors';
import { fetch as appFetch } from '../../src/api/fetch';
import { sendMessage, type StreamHandlers } from '../../src/api/stream';
import { systemSleep, systemTimers } from '../../src/api/timers';
import { useSettingsStore } from '../../src/settings/store';
import { ACTION_ID, issueAction } from '../fakeServer';
import { TEST_SETTINGS } from '../secureStore';

jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
const ID = '0b6c1a3e-5f2d-4c8a-9e7b-1d2f3a4b5c6d';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

/** Records the stream events in order; resolves once `onEnd` came. */
function recordStream(): { handlers: StreamHandlers; events: unknown[]; ended: Promise<void> } {
  const events: unknown[] = [];
  let resolveEnded!: () => void;
  const ended = new Promise<void>((resolve) => {
    resolveEnded = resolve;
  });
  const handlers: StreamHandlers = {
    onStart: (ids) => events.push(['start', ids]),
    onDelta: (text) => events.push(['delta', text]),
    onDone: (id) => events.push(['done', id]),
    onTitle: (title) => events.push(['title', title]),
    onError: (error) => events.push(['error', error]),
    onFailure: (failure) => events.push(['failure', failure]),
    onEnd: (reason) => {
      events.push(['end', reason]);
      resolveEnded();
    },
  };
  return { handlers, events, ended };
}

beforeEach(() => {
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: { ...TEST_SETTINGS } });
});

describe('réglages courants', () => {
  it('rend les réglages du store', () => {
    expect(currentSettings()).toEqual(TEST_SETTINGS);
  });

  it('suit les réglages enregistrés après coup', () => {
    useSettingsStore.setState({
      settings: { serverUrl: 'http://10.0.0.2:3000', accessToken: TEST_SETTINGS.accessToken },
    });

    expect(currentSettings().serverUrl).toBe('http://10.0.0.2:3000');
  });

  it.each([null, undefined])('lève une erreur quand les réglages valent %s', (settings) => {
    useSettingsStore.setState({ settings });

    expect(() => currentSettings()).toThrow();
  });
});

describe('client API de l’appli', () => {
  it('appelle le serveur des réglages avec le code d’accès, par le fetch de l’appli', async () => {
    fetchMock.mockResolvedValueOnce(json({ conversations: [] }));

    await expect(api.listConversations()).resolves.toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${TEST_SETTINGS.serverUrl}/conversations`);
    expect(init?.headers).toMatchObject({
      authorization: `Bearer ${TEST_SETTINGS.accessToken}`,
    });
  });

  it('échoue en « offline » sans appeler le serveur quand les réglages manquent', async () => {
    useSettingsStore.setState({ settings: null });

    const error: unknown = await api.listConversations().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).failure).toEqual({ kind: 'offline' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('client de la mémoire de l’appli', () => {
  it('appelle le serveur des réglages avec le code d’accès, par le fetch de l’appli', async () => {
    fetchMock.mockResolvedValueOnce(json({ facts: [] }));

    await expect(memoryApi.listFacts()).resolves.toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${TEST_SETTINGS.serverUrl}/memory`);
    expect(init?.headers).toMatchObject({
      authorization: `Bearer ${TEST_SETTINGS.accessToken}`,
    });
  });

  it('échoue en « offline » sans appeler le serveur quand les réglages manquent', async () => {
    useSettingsStore.setState({ settings: null });

    const error: unknown = await memoryApi.listFacts().catch((caught: unknown) => caught);

    expect((error as ApiError).failure).toEqual({ kind: 'offline' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('client des actions de l’appli', () => {
  it('appelle le serveur des réglages avec le code d’accès, par le fetch de l’appli', async () => {
    const cancelled = issueAction({ state: 'cancelled' });
    fetchMock.mockResolvedValueOnce(json(cancelled));

    await expect(actionApi.decideAction(ACTION_ID, 'cancel')).resolves.toEqual(cancelled);

    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe(`${TEST_SETTINGS.serverUrl}/actions/${ACTION_ID}/decision`);
    expect(init?.headers).toMatchObject({
      authorization: `Bearer ${TEST_SETTINGS.accessToken}`,
    });
  });
});

describe('dépendances du client de streaming', () => {
  it('utilise le fetch, les minuteries et l’attente de l’appli', () => {
    expect(streamDeps.fetch).toBe(appFetch);
    expect(streamDeps.timers).toBe(systemTimers);
    expect(streamDeps.sleep).toBe(systemSleep);
    expect(streamDeps.getSettings).toBe(currentSettings);
  });

  it('dit la version de l’appli et le système du téléphone', () => {
    expect(streamDeps.clientInfo).toEqual(clientInfoOf(Constants.expoConfig, Platform));
    expect(streamDeps.clientInfo?.platform).toMatch(/^(android|ios) /u);
  });

  it('échoue en « offline » sans appeler le serveur quand les réglages manquent', async () => {
    useSettingsStore.setState({ settings: null });
    const { handlers, events, ended } = recordStream();

    sendMessage(streamDeps, ID, 'Bonjour', handlers);
    await ended;

    expect(events).toEqual([
      ['failure', { kind: 'offline' }],
      ['end', 'error'],
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('envoie le message au serveur des réglages', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ error: { code: 'not_found', message: 'Conversation introuvable.' } }, 404),
    );
    const { handlers, events, ended } = recordStream();

    sendMessage(streamDeps, ID, 'Bonjour', handlers);
    await ended;

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      `${TEST_SETTINGS.serverUrl}/conversations/${ID}/messages`,
    );
    expect(events).toEqual([
      ['failure', { kind: 'not_found' }],
      ['end', 'error'],
    ]);
  });
});
