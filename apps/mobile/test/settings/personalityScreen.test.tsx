import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

import { fetch as appFetch } from '../../src/api/fetch';
import { DEFAULT_PERSONALITY, PERSONALITY_MAX_LENGTH } from '@murphy/shared';
import { useConversationStore } from '../../src/state/conversations';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { resetSecureStore, seedSettings } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));

const fetchMock = jest.mocked(appFetch);
const STORED = 'Tu es direct et efficace.';
const SAVED = 'Personnalité enregistrée.';

const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
  jest.spyOn(console, method),
);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function envelope(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

interface Call {
  method: string;
  url: string;
  body: unknown;
}

/**
 * The server: `GET /personality` answers `stored`, `PUT /personality` echoes the sent text and
 * records it. `onPut` answers first; `undefined` falls back to the echo.
 */
function personalityServer(stored: string, onPut?: (body: unknown) => Response): Call[] {
  const calls: Call[] = [];
  fetchMock.mockImplementation((input, init) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ method, url: input as string, body });
    if (method === 'PUT') {
      if (onPut) return Promise.resolve(onPut(body));
      return Promise.resolve(json({ text: (body as { text: string }).text }));
    }
    return Promise.resolve(json({ text: stored }));
  });
  return calls;
}

async function openScreen(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/personality' });
}

/** The GET answer has arrived: the editor replaces the loading hint. */
async function awaitEditor(): Promise<void> {
  await screen.findByLabelText('Texte de la personnalité');
}

async function type(text: string): Promise<void> {
  await fireEvent.changeText(screen.getByLabelText('Texte de la personnalité'), text);
}

async function press(label: string): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: label }));
}

function button(label: string) {
  return screen.getByRole('button', { name: label });
}

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

beforeEach(() => {
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
  for (const spy of consoleSpies) spy.mockClear();
});

describe('écran Personnalité', () => {
  it('affiche la personnalité enregistrée et le compteur de caractères', async () => {
    personalityServer(STORED);
    await openScreen();
    await awaitEditor();

    const input = screen.getByLabelText('Texte de la personnalité');
    expect(input).toHaveDisplayValue(STORED);
    expect(input.props).toMatchObject({ multiline: true });
    const remaining = String(PERSONALITY_MAX_LENGTH - Array.from(STORED).length);
    expect(screen.getByText(`${remaining} caractères restants`)).toBeTruthy();

    // Un émoji compte pour un caractère, comme le schéma du serveur.
    await type('😀');
    expect(
      screen.getByText(`${String(PERSONALITY_MAX_LENGTH - 1)} caractères restants`),
    ).toBeTruthy();
  });

  it('envoie le texte modifié et confirme l’enregistrement', async () => {
    const calls = personalityServer(STORED);
    await openScreen();
    await awaitEditor();
    await type('Tu es joueur.');

    expect(button('Enregistrer')).toBeEnabled();
    await press('Enregistrer');

    await screen.findByText(SAVED);
    const put = calls.find((call) => call.method === 'PUT');
    expect(put?.body).toEqual({ text: 'Tu es joueur.' });
  });

  it('désactive Enregistrer quand le texte est inchangé', async () => {
    personalityServer(STORED);
    await openScreen();
    await awaitEditor();

    expect(button('Enregistrer')).toBeDisabled();
  });

  it('désactive Enregistrer quand le texte est hors limite', async () => {
    personalityServer(STORED);
    await openScreen();
    await awaitEditor();

    await type('');
    expect(button('Enregistrer')).toBeDisabled();

    await type('a'.repeat(PERSONALITY_MAX_LENGTH + 1));
    expect(button('Enregistrer')).toBeDisabled();
    expect(screen.getByText('Texte trop long')).toBeTruthy();
  });

  it('remet le texte par défaut après confirmation et l’enregistre', async () => {
    const calls = personalityServer(STORED);
    await openScreen();
    await awaitEditor();
    await type('Tu es joueur.');
    await press('Enregistrer');
    await screen.findByText(SAVED);

    await press('Remettre à zéro');
    // La remise à zéro demande une confirmation : le premier appui ne change rien.
    expect(screen.getByLabelText('Texte de la personnalité')).toHaveDisplayValue('Tu es joueur.');

    await press('Confirmer la remise à zéro');
    expect(screen.getByLabelText('Texte de la personnalité')).toHaveDisplayValue(
      DEFAULT_PERSONALITY,
    );
    const put = calls.filter((call) => call.method === 'PUT').at(-1);
    expect(put?.body).toEqual({ text: DEFAULT_PERSONALITY });
  });

  it('garde le texte tapé et affiche l’erreur si l’enregistrement échoue', async () => {
    personalityServer(STORED, () => envelope(500, 'internal', 'Erreur interne du serveur.'));
    await openScreen();
    await awaitEditor();
    await type('Tu es joueur.');

    await press('Enregistrer');

    await screen.findByText('Erreur interne du serveur.');
    expect(screen.getByLabelText('Texte de la personnalité')).toHaveDisplayValue('Tu es joueur.');
    expect(button('Enregistrer')).toBeEnabled();
  });

  it('affiche une erreur si la lecture échoue, sans texte tapé', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Network request failed')));
    await openScreen();

    await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.');
    expect(screen.queryByLabelText('Texte de la personnalité')).toBeNull();
  });

  it('met l’enregistrement en attente pendant l’envoi', async () => {
    let release: (response: Response) => void = () => {
      // Never called before the test resolves the pending PUT itself.
    };
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    fetchMock.mockImplementation((_input, init) => {
      if ((init?.method ?? 'GET') === 'PUT') return pending;
      return Promise.resolve(json({ text: STORED }));
    });
    await openScreen();
    await awaitEditor();
    await type('Tu es joueur.');

    await press('Enregistrer');
    expect(button('Enregistrer')).toBeDisabled();
    expect(screen.getByText('Enregistrement…')).toBeTruthy();

    await act(() => {
      release(json({ text: 'Tu es joueur.' }));
    });
    await screen.findByText(SAVED);
  });
});
