import { MAX_MEMORY_FACT_LENGTH, type MemoryFact } from '@murphy/shared';
import { act, fireEvent, renderRouter, screen, within } from 'expo-router/testing-library';
import { AccessibilityInfo, StyleSheet, type StyleProp, type ViewStyle } from 'react-native';

import { router } from 'expo-router';

import { fetch as appFetch } from '../../src/api/fetch';
import { openMemory } from '../../src/navigation/openMemory';
import { useSettingsStore } from '../../src/settings/store';
import { useConversationStore } from '../../src/state/conversations';
import { colors, MIN_TOUCH, spacing } from '../../src/theme';
import { FACT_CONVERSATION_ID, factId, memoryCard, memoryFact } from '../memoryFixtures';
import { ROUTE_LOAD_TIMEOUT_MS, preloadRoutes } from '../preloadRoutes';
import { scrollBottomPadding } from '../scrollContent';
import { resetSecureStore, seedSettings, TEST_SETTINGS } from '../secureStore';

jest.mock(
  'expo-secure-store/build/ExpoSecureStore',
  () => jest.requireActual<typeof import('../secureStore')>('../secureStore').nativeSecureStoreMock,
);
jest.mock('../../src/api/fetch', () => ({ fetch: jest.fn() }));
// Un téléphone en navigation par boutons, dessiné bord à bord : le bas du défilement en dépend.
const INSETS = { top: 24, bottom: 48, left: 0, right: 0 };
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<object>('react-native-safe-area-context'),
  useSafeAreaInsets: () => INSETS,
}));

const fetchMock = jest.mocked(appFetch);
const BASE = TEST_SETTINGS.serverUrl;

const REMINDER =
  "Murphy lit toute cette fiche à chaque message. Il n'y note jamais de mot de passe, de code, de numéro de carte ni de clé.";
const ALMOST_FULL = (left: number) =>
  `Plus que ${String(left)} places. Ensuite, Murphy fera lui-même de la place en oubliant le fait le moins utile. Tu peux aussi faire le tri dès maintenant.`;
const FULL =
  'Ta fiche est pleine. Pour retenir quelque chose de nouveau, Murphy oubliera le fait le moins utile et te le signalera. Tu pourras toujours annuler.';
const FULL_HINT = "Pour ajouter un fait à la main, supprime d'abord un fait.";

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
  path: string;
  body: unknown;
}

/**
 * The server: holds the card, answers the memory routes like the real one, and the other routes
 * (conversation list, messages) with empty lists. `respond` answers first when it gives a response.
 */
function memoryServer(
  initial: MemoryFact[],
  respond?: (call: Call) => Response | Promise<Response> | undefined,
): { calls: Call[]; card: () => MemoryFact[] } {
  let card = [...initial];
  const calls: Call[] = [];
  fetchMock.mockImplementation((input, init) => {
    const method = init?.method ?? 'GET';
    const path = (input as string).slice(BASE.length);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    const call = { method, path, body };
    calls.push(call);
    const custom = respond?.(call);
    if (custom !== undefined) return Promise.resolve(custom);
    const text = (body as { text?: string } | undefined)?.text ?? '';
    const id = /^\/memory\/([^/]+)$/.exec(path)?.[1];
    if (path === '/memory' && method === 'GET') return Promise.resolve(json({ facts: card }));
    if (path === '/memory' && method === 'POST') {
      const added = memoryFact(1000 + calls.length, {
        text: text.trim(),
        origin: 'manual',
        conversationId: null,
        conversationTitle: null,
      });
      card = [added, ...card];
      return Promise.resolve(json(added, 201));
    }
    if (path === '/memory' && method === 'DELETE') {
      card = [];
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (id !== undefined && method === 'PATCH') {
      card = card.map((f) =>
        // Like the server: a fact added by hand stays `manual`, any other becomes `said`.
        f.id === id
          ? { ...f, text: text.trim(), origin: f.origin === 'manual' ? 'manual' : 'said' }
          : f,
      );
      return Promise.resolve(json(card.find((f) => f.id === id)));
    }
    if (id !== undefined && method === 'DELETE') {
      card = card.filter((f) => f.id !== id);
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    if (path === '/conversations') return Promise.resolve(json({ conversations: [] }));
    return Promise.resolve(json({ messages: [] }));
  });
  return { calls, card: () => card };
}

async function openScreen(): Promise<void> {
  await renderRouter('./src/app', { initialUrl: '/memory' });
}

/** The card is read: the gauge, or the empty state, replaces « Chargement… ». */
async function awaitCard(): Promise<void> {
  await screen.findByTestId('memory-content');
}

function button(name: string | RegExp) {
  return screen.getByRole('button', { name });
}

async function press(name: string | RegExp): Promise<void> {
  await fireEvent.press(button(name));
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as StyleProp<ViewStyle>) ?? {};
}

interface HostNode {
  type: string;
  props: Record<string, unknown>;
  children?: (HostNode | string)[] | null;
}

/** Props of the first native element of this type in the rendered tree. */
function hostProps(type: string): Record<string, unknown> {
  const pending: unknown[] = [screen.toJSON()];
  while (pending.length > 0) {
    const node = pending.shift();
    if (Array.isArray(node)) {
      pending.push(...(node as unknown[]));
    } else if (node !== null && typeof node === 'object') {
      const host = node as HostNode;
      if (host.type === type) return host.props;
      pending.push(...(host.children ?? []));
    }
  }
  throw new Error(`Aucun élément ${type} dans l’arbre rendu`);
}

/** The row of the fact with this text. */
function factRow(text: string) {
  return screen.getByRole('button', { name: new RegExp(`^${text}\\. `) });
}

async function openFact(text: string): Promise<void> {
  await fireEvent.press(factRow(text));
}

function panel(testID = 'memory-panel') {
  return screen.getByTestId(testID);
}

// Les instants des faits sont pris en milieu de matinée UTC : leur jour reste le même dans tous
// les fuseaux des tests (UTC, America/New_York, Pacific/Kiritimati).
const GRENOBLE = memoryFact(1, {
  text: 'Habite à Grenoble',
  origin: 'said',
  updatedAt: '2026-12-03T08:00:00.000Z',
});
const RUNNING = memoryFact(2, {
  text: 'Va courir le dimanche matin',
  origin: 'inferred',
  updatedAt: '2026-12-01T08:00:00.000Z',
  conversationTitle: 'Sortie du dimanche',
});
const TUTOIEMENT = memoryFact(3, {
  text: 'Préfère le tutoiement',
  origin: 'manual',
  updatedAt: '2026-11-24T08:00:00.000Z',
  conversationId: null,
  conversationTitle: null,
});
const COMPUTING = memoryFact(4, {
  text: 'Travaille dans l’informatique',
  origin: 'inferred',
  updatedAt: '2026-11-30T08:00:00.000Z',
  conversationId: null,
  conversationTitle: null,
});
const CARD = [GRENOBLE, RUNNING, TUTOIEMENT, COMPUTING];

beforeAll(preloadRoutes, ROUTE_LOAD_TIMEOUT_MS);

let listRead: jest.SpyInstance;

beforeEach(() => {
  // The day the dates of the facts are read against: renderRouter keeps this clock. Fifteen
  // hours of the machine's own zone, so the tests' time zone changes nothing.
  jest.useFakeTimers({ now: new Date(2026, 11, 3, 15, 0, 0, 0) });
  resetSecureStore();
  seedSettings();
  fetchMock.mockReset();
  useSettingsStore.setState({ settings: undefined });
  listRead = jest
    .spyOn(useConversationStore.getState(), 'refreshList')
    .mockResolvedValue({ ok: true, value: [] });
});

afterEach(() => {
  listRead.mockRestore();
  jest.useRealTimers();
});

describe('écran Mémoire', () => {
  it('laisse la place à la barre de navigation sous le défilement (#500)', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    expect(scrollBottomPadding('memory-screen')).toBe(INSETS.bottom + spacing[4]);
  });

  it('s’intitule « Mémoire »', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    // La pile native porte le titre dans la configuration de l'en-tête, pas dans un texte.
    expect(hostProps('RNSScreenStackHeaderConfig')).toMatchObject({ title: 'Mémoire' });
  });

  it('laisse passer le toucher d’un bouton quand le clavier est ouvert', async () => {
    // Les panneaux sont rendus dans la liste : sans cela, le premier toucher sur « Ajouter » ou
    // « Enregistrer », clavier ouvert, ne ferait que fermer le clavier (vu sur l'émulateur).
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    expect(screen.getByTestId('memory-screen')).toHaveProp('keyboardShouldPersistTaps', 'handled');
  });

  it('montre la jauge, en barre de progression, et le rappel', async () => {
    memoryServer(memoryCard(23));
    await openScreen();
    await awaitCard();

    const gauge = screen.getByRole('progressbar');
    expect(gauge.props['accessibilityValue']).toEqual({
      min: 0,
      max: 100,
      now: 23,
      text: '23 faits sur 100',
    });
    expect(gauge.props['accessibilityLabel']).toBe('Remplissage de la mémoire');
    expect(screen.getByText('23 / 100')).toBeOnTheScreen();
    expect(screen.getByText(REMINDER)).toBeOnTheScreen();
    expect(screen.getByTestId('memory-gauge-fill')).toHaveStyle({
      width: '23%',
      backgroundColor: colors.accent,
    });
  });

  it('liste les faits dans l’ordre du serveur, avec l’origine en toutes lettres et la date', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    const rows = screen.getAllByTestId('memory-fact');
    expect(rows.map((row) => row.props['accessibilityLabel'] as string)).toEqual([
      'Habite à Grenoble. Dit par toi, le 3 décembre.',
      'Va courir le dimanche matin. Déduit par Murphy, le 1er décembre.',
      'Préfère le tutoiement. Ajouté par toi, le 24 novembre.',
      'Travaille dans l’informatique. Déduit par Murphy, le 30 novembre.',
    ]);
    expect(screen.getByText('Dit par toi · 3 déc.')).toBeOnTheScreen();
    // Le ✦ est une icône Lucide maintenant : la ligne de méta garde la couleur d'accent.
    expect(screen.getByText('Déduit par Murphy · 1er déc.')).toHaveStyle({
      color: colors.accent,
    });
    expect(screen.getByText('Ajouté par toi · 24 nov.')).toBeOnTheScreen();
  });

  it('donne à chaque fait 56 px, un indice et les actions « Corriger » et « Supprimer »', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    const row = factRow('Habite à Grenoble');
    expect(flatStyle(row).minHeight).toBeGreaterThanOrEqual(56);
    expect(row.props['accessibilityHint']).toBe('Ouvre le panneau pour corriger ou supprimer');
    expect(row.props['accessibilityActions']).toEqual([
      { name: 'correct', label: 'Corriger' },
      { name: 'delete', label: 'Supprimer' },
    ]);
  });

  it('donne 44 px aux boutons « Ajouter un fait » et « Tout effacer »', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    for (const name of ['Ajouter un fait', 'Tout effacer']) {
      expect(flatStyle(button(name)).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });

  it('dessine « Ajouter un fait » neutre : bordure grise, texte clair', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    expect(button('Ajouter un fait')).toHaveStyle({ borderColor: colors.borderStrong });
    expect(within(button('Ajouter un fait')).getByText('Ajouter un fait')).toHaveStyle({
      color: colors.textStrong,
    });
    expect(within(button('Tout effacer')).getByText('Tout effacer')).toHaveStyle({
      color: colors.danger,
    });
  });

  it('montre l’état vide, avec l’ajout à la main, sans jauge ni « Tout effacer »', async () => {
    memoryServer([]);
    await openScreen();
    await awaitCard();

    expect(screen.getByText('Murphy ne sait encore rien de toi')).toBeOnTheScreen();
    expect(
      screen.getByText('Il ne note jamais de mot de passe, de code, de numéro de carte ni de clé.'),
    ).toBeOnTheScreen();
    expect(button('Ajouter un fait')).toBeEnabled();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Tout effacer' })).toBeNull();
  });

  it('affiche « Chargement… » puis une erreur si la fiche ne peut pas être lue', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Network request failed')));
    await openScreen();

    await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ajouter un fait' })).toBeNull();
  });

  it('« Réessayer » relit la fiche après un échec, sans quitter l’écran (#520)', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Network request failed')));
    await openScreen();
    await screen.findByText('Murphy fait dodo : impossible de joindre le serveur.');

    memoryServer([]);
    await press('Réessayer');

    await awaitCard();
    expect(screen.queryByText('Murphy fait dodo : impossible de joindre le serveur.')).toBeNull();
    expect(button('Ajouter un fait')).toBeEnabled();
  });
});

describe('fiche presque pleine ou pleine', () => {
  it('reste violette et sans message à 89 faits', async () => {
    memoryServer(memoryCard(89));
    await openScreen();
    await awaitCard();

    expect(screen.getByTestId('memory-gauge-fill')).toHaveStyle({ backgroundColor: colors.accent });
    expect(screen.queryByText(/Plus que/)).toBeNull();
  });

  it('passe au jaune à 90 faits, avec le message des places restantes', async () => {
    memoryServer(memoryCard(90));
    await openScreen();
    await awaitCard();

    expect(screen.getByTestId('memory-gauge-fill')).toHaveStyle({
      backgroundColor: colors.warning,
    });
    expect(screen.getByText(ALMOST_FULL(10))).toHaveStyle({ color: colors.warning });
    expect(screen.getByTestId('memory-callout')).toHaveStyle({
      backgroundColor: colors.warningBackground,
    });
    expect(button('Ajouter un fait')).toBeEnabled();
  });

  it('dit « Plus que 1 place » au singulier à 99 faits', async () => {
    memoryServer(memoryCard(99));
    await openScreen();
    await awaitCard();

    expect(
      screen.getByText(
        'Plus que 1 place. Ensuite, Murphy fera lui-même de la place en oubliant le fait le moins utile. Tu peux aussi faire le tri dès maintenant.',
      ),
    ).toBeOnTheScreen();
  });

  it('passe au rouge à 100 faits, et désactive l’ajout à la main en disant pourquoi', async () => {
    memoryServer(memoryCard(100));
    await openScreen();
    await awaitCard();

    expect(screen.getByTestId('memory-gauge-fill')).toHaveStyle({
      width: '100%',
      backgroundColor: colors.danger,
    });
    expect(screen.getByText(FULL)).toHaveStyle({ color: colors.danger });
    expect(screen.getByTestId('memory-callout')).toHaveStyle({
      backgroundColor: colors.dangerBackground,
    });
    expect(screen.queryByText(/Plus que/)).toBeNull();
    const add = button('Ajouter un fait');
    expect(add).toBeDisabled();
    expect(add.props['accessibilityHint']).toBe(FULL_HINT);
    expect(screen.getByText(FULL_HINT)).toBeOnTheScreen();
  });
});

describe('panneau d’un fait', () => {
  it('montre le fait, son origine, sa date et la discussion d’origine', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    await openFact('Habite à Grenoble');

    const sheet = within(panel());
    expect(sheet.getByRole('header')).toHaveTextContent('Habite à Grenoble');
    expect(sheet.getByText('Dit par toi, le 3 décembre')).toBeOnTheScreen();
    const link = sheet.getByRole('link', { name: 'Appris dans « Marchés du samedi »' });
    expect(link.props['accessibilityHint']).toBe('Ouvre la discussion');
    expect(flatStyle(link).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    expect(sheet.getByRole('button', { name: 'Corriger' })).toBeOnTheScreen();
    expect(sheet.getByRole('button', { name: 'Supprimer' })).toBeOnTheScreen();
  });

  it('ouvre la discussion d’origine', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');

    await fireEvent.press(screen.getByRole('link', { name: /Marchés du samedi/ }));

    expect(screen).toHavePathname(`/c/${FACT_CONVERSATION_ID}`);
    expect(screen.queryByTestId('memory-panel')).toBeNull();
  });

  it('dit « Appris dans une discussion supprimée », sans lien', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    await openFact('Travaille dans l’informatique');

    expect(screen.getByText('Appris dans une discussion supprimée')).toBeOnTheScreen();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('dit « Ajouté à la main » pour un fait ajouté par toi', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    await openFact('Préfère le tutoiement');

    expect(screen.getByText('Ajouté à la main')).toBeOnTheScreen();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('se ferme avec le retour d’Android', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');

    await fireEvent(panel(), 'requestClose');

    expect(screen.queryByTestId('memory-panel')).toBeNull();
    expect(screen).toHavePathname('/memory');
  });

  it('se ferme en touchant à côté', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');

    await fireEvent.press(
      screen.getByRole('button', { name: 'Fermer le panneau', includeHiddenElements: true }),
    );

    expect(screen.queryByTestId('memory-panel')).toBeNull();
  });

  it('garde le focus des lecteurs d’écran, et se ferme avec leur geste « retour »', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');

    const sheet = screen.getByTestId('memory-panel-sheet');
    expect(sheet).toHaveProp('accessibilityViewIsModal', true);
    await fireEvent(sheet, 'accessibilityEscape');

    expect(screen.queryByTestId('memory-panel')).toBeNull();
  });

  it('donne 44 px à ses boutons', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');

    for (const name of ['Corriger', 'Supprimer']) {
      expect(
        flatStyle(within(panel()).getByRole('button', { name })).minHeight,
      ).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });
});

describe('corriger un fait', () => {
  it('ouvre un champ prérempli avec un compteur sur 120', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');

    await press('Corriger');

    const input = screen.getByLabelText('Le fait');
    expect(input).toHaveDisplayValue('Habite à Grenoble');
    expect(screen.getByText(`17 / ${String(MAX_MEMORY_FACT_LENGTH)}`)).toBeOnTheScreen();
    expect(screen.getByTestId('memory-panel-veil')).toHaveStyle({ flexDirection: 'column' });

    await fireEvent.changeText(input, 'Habite à Annecy 😀');
    expect(screen.getByText('17 / 120')).toBeOnTheScreen();

    // Comme le serveur, sans les espaces du début et de la fin.
    await fireEvent.changeText(input, '  Habite à Annecy  ');
    expect(screen.getByText('15 / 120')).toBeOnTheScreen();
  });

  it('envoie la correction, met la liste à jour et l’annonce', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Corriger');

    await fireEvent.changeText(screen.getByLabelText('Le fait'), '  Habite à Annecy ');
    await press('Enregistrer');

    await screen.findByText('Habite à Annecy');
    expect(screen.queryByTestId('memory-panel')).toBeNull();
    expect(calls.find((c) => c.method === 'PATCH')).toEqual({
      method: 'PATCH',
      path: `/memory/${factId(1)}`,
      body: { text: 'Habite à Annecy' },
    });
    expect(screen.getAllByTestId('memory-fact')[0]).toHaveProp(
      'accessibilityLabel',
      'Habite à Annecy. Dit par toi, le 3 décembre.',
    );
    expect(announce).toHaveBeenCalledWith('Corrigé : Habite à Annecy');
  });

  it('valide aussi depuis la touche Entrée du clavier', async () => {
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Corriger');
    await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Habite à Annecy');

    await fireEvent(screen.getByLabelText('Le fait'), 'submitEditing');

    await screen.findByText('Habite à Annecy');
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
  });

  it('un fait ajouté à la main et corrigé reste « Ajouté par toi », sans discussion', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Préfère le tutoiement');
    await press('Corriger');
    await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Préfère le vouvoiement');
    await press('Enregistrer');
    await screen.findByText('Préfère le vouvoiement');

    await openFact('Préfère le vouvoiement');

    expect(screen.getByText('Ajouté par toi, le 24 novembre')).toBeOnTheScreen();
    expect(screen.getByText('Ajouté à la main')).toBeOnTheScreen();
    expect(screen.queryByText('Appris dans une discussion supprimée')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('refuse un fait vide, trop long ou inchangé', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Corriger');

    expect(button('Enregistrer')).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Le fait'), '   ');
    expect(button('Enregistrer')).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Le fait'), 'a'.repeat(121));
    expect(button('Enregistrer')).toBeDisabled();
    expect(screen.getByText('121 / 120')).toHaveStyle({ color: colors.danger });
    await fireEvent.changeText(screen.getByLabelText('Le fait'), 'a'.repeat(120));
    expect(button('Enregistrer')).toBeEnabled();
  });

  it('garde le panneau et le message du serveur en cas de refus', async () => {
    const refusal =
      "Ce fait ressemble à un mot de passe, un code, un numéro de carte ou une clé : il n'est pas enregistré.";
    memoryServer(CARD, (call) =>
      call.method === 'PATCH' ? envelope(400, 'invalid_request', refusal) : undefined,
    );
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Corriger');
    await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Mot de passe : soleil42');

    await press('Enregistrer');

    await screen.findByText(refusal);
    expect(screen.getByLabelText('Le fait')).toHaveDisplayValue('Mot de passe : soleil42');
  });

  it('retire de la liste un fait que le serveur ne connaît plus (404), avec le message', async () => {
    memoryServer(CARD, (call) =>
      call.method === 'PATCH' ? envelope(404, 'not_found', 'Fait introuvable.') : undefined,
    );
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Corriger');
    await fireEvent.changeText(screen.getByLabelText('Le fait'), 'Habite à Annecy');

    await press('Enregistrer');

    await screen.findByText('Fait introuvable.');
    await fireEvent(panel(), 'requestClose');
    expect(screen.queryByRole('button', { name: /^Habite à Grenoble\. / })).toBeNull();
    expect(screen.getByText('3 / 100')).toBeOnTheScreen();
  });

  it('« Annuler » revient au panneau du fait sans rien envoyer', async () => {
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Corriger');

    await press('Annuler');

    expect(within(panel()).getByRole('button', { name: 'Corriger' })).toBeOnTheScreen();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('l’action « Corriger » d’un lecteur d’écran ouvre directement le champ', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    await fireEvent(factRow('Habite à Grenoble'), 'accessibilityAction', {
      nativeEvent: { actionName: 'correct' },
    });

    expect(screen.getByLabelText('Le fait')).toHaveDisplayValue('Habite à Grenoble');
  });
});

describe('supprimer un fait', () => {
  it('demande une confirmation, annoncée, sans rien envoyer', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');

    await press('Supprimer');

    expect(within(panel()).getByRole('header')).toHaveTextContent('Supprimer ce fait ?');
    const question = "« Habite à Grenoble » sera effacé. Murphy ne s'en souviendra plus.";
    expect(screen.getByText(question)).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledWith(`Supprimer ce fait ? ${question}`);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('supprime après confirmation, retire le fait et met la jauge à jour', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Supprimer');

    await fireEvent.press(within(panel()).getByRole('button', { name: 'Supprimer' }));

    expect(screen.queryByTestId('memory-panel')).toBeNull();
    expect(screen.queryByText('Habite à Grenoble')).toBeNull();
    expect(screen.getByText('3 / 100')).toBeOnTheScreen();
    expect(calls.find((c) => c.method === 'DELETE')?.path).toBe(`/memory/${factId(1)}`);
    expect(announce).toHaveBeenCalledWith('Supprimé : Habite à Grenoble');
  });

  it('« Annuler » revient au panneau du fait sans rien supprimer', async () => {
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Supprimer');

    await press('Annuler');

    expect(within(panel()).getByRole('header')).toHaveTextContent('Habite à Grenoble');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('l’action « Supprimer » d’un lecteur d’écran ouvre directement la confirmation', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    await fireEvent(factRow('Habite à Grenoble'), 'accessibilityAction', {
      nativeEvent: { actionName: 'delete' },
    });

    expect(within(panel()).getByRole('header')).toHaveTextContent('Supprimer ce fait ?');
  });

  it('garde le panneau avec le message en cas d’échec, et le fait', async () => {
    memoryServer(CARD, (call) =>
      call.method === 'DELETE'
        ? envelope(500, 'internal', 'Erreur interne du serveur.')
        : undefined,
    );
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Supprimer');

    await fireEvent.press(within(panel()).getByRole('button', { name: 'Supprimer' }));

    await screen.findByText('Erreur interne du serveur.');
    expect(panel()).toBeOnTheScreen();
    await fireEvent(panel(), 'requestClose');
    expect(factRow('Habite à Grenoble')).toBeOnTheScreen();
  });

  it('retire de la liste un fait que le serveur ne connaît plus (404), avec le message', async () => {
    memoryServer(CARD, (call) =>
      call.method === 'DELETE' ? envelope(404, 'not_found', 'Fait introuvable.') : undefined,
    );
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Supprimer');

    await fireEvent.press(within(panel()).getByRole('button', { name: 'Supprimer' }));

    await screen.findByText('Fait introuvable.');
    expect(panel()).toBeOnTheScreen();
    await fireEvent(panel(), 'requestClose');
    expect(screen.queryByRole('button', { name: /^Habite à Grenoble\. / })).toBeNull();
    expect(screen.getByText('3 / 100')).toBeOnTheScreen();
  });

  it('pendant l’envoi, le panneau ne se ferme pas et « Supprimer » est occupé', async () => {
    let release: (response: Response) => void = () => {
      // Remplacé par la promesse ci-dessous.
    };
    memoryServer(CARD, (call) =>
      call.method === 'DELETE'
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : undefined,
    );
    await openScreen();
    await awaitCard();
    await openFact('Habite à Grenoble');
    await press('Supprimer');

    await fireEvent.press(within(panel()).getByRole('button', { name: 'Supprimer' }));
    expect(within(panel()).getByRole('button', { name: 'Supprimer' })).toBeBusy();
    await fireEvent(panel(), 'requestClose');
    expect(panel()).toBeOnTheScreen();

    await act(() => {
      release(new Response(null, { status: 204 }));
    });
    expect(screen.queryByTestId('memory-panel')).toBeNull();
  });
});

describe('ajouter un fait à la main', () => {
  it('ouvre un champ vide avec un compteur, en haut de l’écran', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    await press('Ajouter un fait');

    expect(within(panel()).getByRole('header')).toHaveTextContent('Ajouter un fait');
    expect(screen.getByLabelText('Ce que Murphy doit savoir')).toHaveDisplayValue('');
    expect(screen.getByText('0 / 120')).toBeOnTheScreen();
    expect(button('Ajouter')).toBeDisabled();
    expect(screen.getByTestId('memory-panel-veil')).toHaveStyle({ flexDirection: 'column' });
  });

  it('donne au champ un identifiant stable, distinct de son étiquette (parcours Maestro)', async () => {
    memoryServer(CARD);
    await openScreen();
    await awaitCard();

    await press('Ajouter un fait');

    expect(screen.getByTestId('memory-fact-input')).toBe(
      screen.getByLabelText('Ce que Murphy doit savoir'),
    );
  });

  it('ajoute le fait en tête de liste et l’annonce', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await press('Ajouter un fait');

    await fireEvent.changeText(
      screen.getByLabelText('Ce que Murphy doit savoir'),
      'Joue au tennis',
    );
    expect(screen.getByText('14 / 120')).toBeOnTheScreen();
    await press('Ajouter');

    await screen.findByText('Joue au tennis');
    expect(screen.queryByTestId('memory-panel')).toBeNull();
    expect(calls.find((c) => c.method === 'POST')).toEqual({
      method: 'POST',
      path: '/memory',
      body: { text: 'Joue au tennis' },
    });
    expect(screen.getAllByTestId('memory-fact')[0]).toHaveProp(
      'accessibilityLabel',
      'Joue au tennis. Ajouté par toi, le 3 décembre.',
    );
    expect(screen.getByText('5 / 100')).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledWith('Ajouté : Joue au tennis');
  });

  it('ajoute aussi depuis l’état vide', async () => {
    memoryServer([]);
    await openScreen();
    await awaitCard();
    await press('Ajouter un fait');

    await fireEvent.changeText(
      screen.getByLabelText('Ce que Murphy doit savoir'),
      'Joue au tennis',
    );
    await press('Ajouter');

    await screen.findByText('Joue au tennis');
    expect(screen.queryByText('Murphy ne sait encore rien de toi')).toBeNull();
    expect(screen.getByText('1 / 100')).toBeOnTheScreen();
  });

  it('garde le panneau et le message du serveur quand la fiche est pleine', async () => {
    const full = "Ta fiche est pleine. Pour ajouter un fait à la main, supprime d'abord un fait.";
    memoryServer(CARD, (call) =>
      call.method === 'POST' ? envelope(409, 'conflict', full) : undefined,
    );
    await openScreen();
    await awaitCard();
    await press('Ajouter un fait');
    await fireEvent.changeText(
      screen.getByLabelText('Ce que Murphy doit savoir'),
      'Joue au tennis',
    );

    await press('Ajouter');

    await screen.findByText(full);
    expect(screen.getByLabelText('Ce que Murphy doit savoir')).toHaveDisplayValue('Joue au tennis');
  });

  it('« Annuler » ferme le panneau sans rien envoyer', async () => {
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await press('Ajouter un fait');

    await press('Annuler');

    expect(screen.queryByTestId('memory-panel')).toBeNull();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });
});

describe('tout effacer', () => {
  it('demande une confirmation qui dit que les discussions ne sont pas touchées', async () => {
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();

    await press('Tout effacer');

    expect(within(panel()).getByRole('header')).toHaveTextContent('Tout effacer ?');
    expect(
      screen.getByText('Les 4 faits seront effacés. Murphy ne se souviendra plus de rien sur toi.'),
    ).toBeOnTheScreen();
    expect(
      screen.getByText('Tes discussions ne sont pas touchées : Murphy pourra toujours y chercher.'),
    ).toBeOnTheScreen();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('dit « Le fait sera effacé » pour un seul fait', async () => {
    memoryServer([GRENOBLE]);
    await openScreen();
    await awaitCard();

    await press('Tout effacer');

    expect(
      screen.getByText('Le fait sera effacé. Murphy ne se souviendra plus de rien sur toi.'),
    ).toBeOnTheScreen();
  });

  it('vide la fiche après confirmation et montre l’état vide', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await press('Tout effacer');

    await fireEvent.press(within(panel()).getByRole('button', { name: 'Tout effacer' }));

    await screen.findByText('Murphy ne sait encore rien de toi');
    expect(screen.queryByTestId('memory-panel')).toBeNull();
    expect(calls.find((c) => c.method === 'DELETE')?.path).toBe('/memory');
    expect(announce).toHaveBeenCalledWith('Mémoire effacée');
  });

  it('« Annuler » ferme le panneau sans rien effacer', async () => {
    const { calls } = memoryServer(CARD);
    await openScreen();
    await awaitCard();
    await press('Tout effacer');

    await press('Annuler');

    expect(screen.queryByTestId('memory-panel')).toBeNull();
    expect(screen.getAllByTestId('memory-fact')).toHaveLength(4);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});

describe('accès à l’écran Mémoire', () => {
  it('s’ouvre par-dessus une discussion, et le retour y ramène', async () => {
    memoryServer(CARD);
    await renderRouter('./src/app', { initialUrl: `/c/${FACT_CONVERSATION_ID}` });

    await act(() => {
      openMemory();
    });
    await awaitCard();
    expect(screen).toHavePathname('/memory');

    await act(() => {
      router.back();
    });
    expect(screen).toHavePathname(`/c/${FACT_CONVERSATION_ID}`);
  });

  it('met à jour le compteur des Réglages au retour', async () => {
    memoryServer(CARD);
    await renderRouter('./src/app', { initialUrl: '/settings' });
    await fireEvent.press(await screen.findByRole('button', { name: 'Mémoire, 4 faits sur 100' }));
    await awaitCard();
    await press('Ajouter un fait');
    await fireEvent.changeText(
      screen.getByLabelText('Ce que Murphy doit savoir'),
      'Joue au tennis',
    );
    await press('Ajouter');
    await screen.findByText('Joue au tennis');

    await act(() => {
      router.back();
    });

    expect(
      await screen.findByRole('button', { name: 'Mémoire, 5 faits sur 100' }),
    ).toBeOnTheScreen();
  });
});
