import { renumberCitations, type ListToolResult, type Source } from '@murphy/shared';
import { act, fireEvent, render, screen, userEvent, within } from '@testing-library/react-native';
import {
  AccessibilityInfo,
  Alert,
  Animated,
  Linking,
  StyleSheet,
  type Insets,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { ACCESSORIES } from '../../src/format/activity';
import type { ActivityStep } from '../../src/state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH } from '../../src/theme';
import type { TestInstance } from 'test-renderer';
import {
  ACTION_ID,
  conversationSource,
  issueAction,
  listCard,
  reminderCard,
  source,
  timerCard,
} from '../fakeServer';
import { mailShowCard } from '../mailFixtures';
import { recipeSummary } from '../recipesFixtures';

/** Each render of the row under the reply (pill of the sources, « N étapes »). */
const mockCitedSourcesRender = jest.fn();
jest.mock('../../src/components/CitedSources', () => {
  const actual = jest.requireActual<typeof import('../../src/components/CitedSources')>(
    '../../src/components/CitedSources',
  );
  const { createElement, memo } = jest.requireActual<typeof import('react')>('react');
  return {
    ...actual,
    CitedSources: memo(function CountedCitedSources(
      props: Parameters<typeof actual.CitedSources>[0],
    ) {
      mockCitedSourcesRender();
      return createElement(actual.CitedSources, props);
    }),
  };
});

const openURL = jest.spyOn(Linking, 'openURL');

beforeEach(() => {
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
});

function renderedTree(): string {
  return JSON.stringify(screen.toJSON());
}

/** The accent colour, as it shows in the rendered tree. */
const ACCENT_COLOR = `"color":"${colors.accent}"`;

type Mood = 'content' | 'reflechit' | 'ecrit' | 'oups' | 'travaille';

/** The mascot in this mood. It is hidden from screen readers: the cell speaks for it. */
function mascot(mood: Mood) {
  return screen.getByTestId(`murphy-${mood}`, { includeHiddenElements: true });
}

function queryMascot(mood: Mood) {
  return screen.queryByTestId(`murphy-${mood}`, { includeHiddenElements: true });
}

/**
 * The mascot is no focusable element of its own: no image, and no mood label anywhere but on the
 * cell itself.
 */
function expectSilentMascot(): void {
  expect(screen.queryByRole('image', { includeHiddenElements: true })).toBeNull();
  const cell = screen.getByTestId('assistant-message');
  const moodLabels = screen.queryAllByLabelText(
    /^Murphy (est content|réfléchit|écrit|a eu un souci|fait dodo|travaille)$/,
    { includeHiddenElements: true },
  );
  expect(moodLabels.filter((element) => element !== cell)).toEqual([]);
}

/** The rendered tree without the mascot, which is drawn in SVG. */
function treeWithoutMascot(): string {
  const mascot = JSON.stringify(
    screen.getByTestId(/^murphy-/, { includeHiddenElements: true }).toJSON(),
  );
  const tree = renderedTree();
  expect(tree).toContain(mascot);
  return tree.replace(mascot, '');
}

function textStyle(text: string): TextStyle {
  return StyleSheet.flatten(screen.getByText(text).props['style'] as TextStyle) ?? {};
}

async function renderReply(
  content: string,
  status: Parameters<typeof AssistantMessage>[0]['status'] = 'complete',
  onCopy = jest.fn(),
) {
  await render(<AssistantMessage content={content} status={status} onCopy={onCopy} />);
  return onCopy;
}

describe('message de Murphy', () => {
  it('porte le nom « Murphy » et la mascotte contente, sans bulle', async () => {
    await renderReply('Bonjour !');

    expect(screen.getByText('Murphy')).toBeOnTheScreen();
    expect(mascot('content')).toBeOnTheScreen();
    // « Murphy » est déjà dit : la cellule n'ajoute ni l'humeur, ni un arrêt pour la mascotte.
    expectSilentMascot();
    expect(
      screen.queryByLabelText('Murphy est content', { includeHiddenElements: true }),
    ).toBeNull();
    expect(screen.getByTestId('assistant-message').props['accessibilityLabel']).toBeUndefined();
    // La mascotte remplace l'emplacement neutre de la tâche 6.
    expect(screen.queryByTestId('murphy-avatar')).toBeNull();
    expect(screen.getByTestId('assistant-message')).not.toHaveStyle({
      backgroundColor: colors.userBubble,
    });
  });

  it('rend le Markdown avec les polices et les couleurs du thème', async () => {
    await renderReply('Du **gras**, de l’*italique* et du `code`.\n\n```\nconst a = 1;\n```');

    expect(textStyle('gras')).toMatchObject({ fontFamily: fontFamily.bold, color: colors.text });
    expect(textStyle('italique')).toMatchObject({ fontStyle: 'italic' });
    expect(textStyle('code')).toMatchObject({ fontFamily: fontFamily.mono });
    expect(textStyle('const a = 1;')).toMatchObject({ fontFamily: fontFamily.mono });
  });

  it('rend les listes et les titres', async () => {
    await renderReply('# Courses\n\n- œufs\n- farine');

    expect(screen.getByText('Courses')).toBeOnTheScreen();
    expect(screen.getByText('œufs')).toBeOnTheScreen();
    expect(screen.getByText('farine')).toBeOnTheScreen();
  });

  it('aligne le texte des listes à puces sur celui des listes numérotées', async () => {
    await renderReply('Courses :\n\n- œufs\n- farine\n\n1. une pinnacle\n2. deux pincées');

    // La boîte du marqueur des puces a la même largeur que celle des numéros : le texte des deux
    // sortes de listes part du même bord. La puce ne touche pas la première lettre.
    const lines = screen.getAllByTestId('marked-list-item');
    expect(lines).toHaveLength(4);
    const boxOf = (line: TestInstance): number => {
      const box = within(line).getByTestId('marker-box', { includeHiddenElements: true });
      const style = StyleSheet.flatten(box.props['style'] as ViewStyle) ?? {};
      return Number(style.width ?? 0);
    };
    const [bulletLine, , numberLine] = lines;
    if (bulletLine === undefined || numberLine === undefined) throw new Error('Listes absentes');
    const bullets = boxOf(bulletLine);
    const numbers = boxOf(numberLine);
    expect(bullets).toBe(numbers);
    expect(bullets).toBeCloseTo(3 * fontSize.body * 0.6);
  });

  it('ouvre un lien web dans le navigateur', async () => {
    await renderReply('Voir [la recette](https://example.com/crepes).');

    await fireEvent.press(screen.getByText('la recette'));

    expect(openURL).toHaveBeenCalledWith('https://example.com/crepes');
  });

  it('ouvre un lien mailto', async () => {
    await renderReply('[Écrire](mailto:quelquun@example.com)');

    await fireEvent.press(screen.getByText('Écrire'));

    expect(openURL).toHaveBeenCalledWith('mailto:quelquun@example.com');
  });

  it('prévient avant d’ouvrir un lien vers le réseau local, comme pour une source', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await renderReply('Voir [la box](http://192.168.1.1/admin).');

    await fireEvent.press(screen.getByText('la box'));

    expect(openURL).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(
      'Adresse locale',
      expect.stringContaining('http://192.168.1.1/admin'),
      expect.any(Array),
    );
    alert.mockRestore();
  });

  it('annonce le lien en français', async () => {
    await renderReply('[la recette](https://example.com/crepes)');

    expect(screen.getByRole('link', { name: 'la recette' })).toBeOnTheScreen();
  });

  it.each([
    'javascript:alert(1)',
    'intent://scan/#Intent;end',
    'file:///etc/passwd',
    'murphy://c/1',
    '/relatif',
  ])('n’ouvre pas un lien %s : il reste du texte', async (href) => {
    await renderReply(`[piège](${href})`);

    expect(screen.queryByRole('link')).toBeNull();
    await fireEvent.press(screen.getByText('piège'));
    expect(openURL).not.toHaveBeenCalled();
  });

  it('ne journalise rien quand le lien ne s’ouvre pas', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    openURL.mockRejectedValueOnce(new Error('Aucune appli'));
    await renderReply('[la recette](https://example.com/crepes)');

    await fireEvent.press(screen.getByText('la recette'));
    await Promise.resolve();

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('ne charge aucune image distante : il affiche son texte alternatif', async () => {
    await renderReply(
      '![une crêpe](https://example.com/crepe.png)\n\n![](https://example.com/b.svg)',
    );

    // Ni image native, ni adresse de l'image dans l'arbre rendu : rien n'est téléchargé. Le seul
    // SVG est celui de la mascotte.
    expect(renderedTree()).not.toMatch(/crepe\.png|b\.svg|RCTImage/);
    expect(treeWithoutMascot()).not.toMatch(/RNSVG/);
    expect(screen.getByText('[image : une crêpe]')).toBeOnTheScreen();
    expect(screen.getByText('[image]')).toBeOnTheScreen();
  });

  it('une image dans un lien garde le lien, sans charger l’image', async () => {
    await renderReply('[![logo](https://example.com/l.png)](https://example.com)');

    expect(renderedTree()).not.toMatch(/l\.png|RCTImage/);
    await fireEvent.press(screen.getByText('[image : logo]'));
    expect(openURL).toHaveBeenCalledWith('https://example.com/');
  });

  it('ouvre un lien Markdown tel qu’il a été vérifié', async () => {
    // « \\ » en Markdown donne une barre oblique inverse dans l'adresse du lien.
    await renderReply('[Crêpes](https://exemple.fr\\\\@127.0.0.1/)');

    await fireEvent.press(screen.getByText('Crêpes'));

    expect(openURL).toHaveBeenCalledWith('https://exemple.fr/@127.0.0.1/');
  });

  it('une image dans un lien interdit ne l’ouvre pas', async () => {
    await renderReply('[![logo](https://example.com/l.png)](javascript:alert(1))');

    expect(screen.queryByRole('link')).toBeNull();
    await fireEvent.press(screen.getByText('[image : logo]'));
    expect(openURL).not.toHaveBeenCalled();
  });

  /** The view that holds a status shown beside the name: it hides it from screen readers. */
  function statusHolder(text: string): TestInstance {
    // The walk starts at the text itself: it may already carry what hides it.
    let node: TestInstance | null = screen.getByText(text, { includeHiddenElements: true });
    while (node !== null && node.props['accessibilityElementsHidden'] === undefined) {
      node = node.parent;
    }
    if (node === null) throw new Error(`Aucune vue cachée autour de « ${text} »`);
    return node;
  }

  it('montre que Murphy réfléchit tant que rien n’est arrivé', async () => {
    await renderReply('', 'streaming');

    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(queryMascot('content')).toBeNull();
    // La cellule annonce l'attente, sans arrêt séparé pour la mascotte.
    expect(screen.getByLabelText('Murphy réfléchit')).toBe(screen.getByTestId('assistant-message'));
    expectSilentMascot();
    // L'en-tête le dit aussi, à la place des trois points d'avant — pour les yeux seulement :
    // l'étiquette de la cellule le dit déjà au lecteur d'écran.
    expect(statusHolder('réfléchit…').props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(screen.queryByText('réfléchit…')).toBeNull();
    expect(screen.queryByText('…')).toBeNull();
  });

  it('montre le texte reçu pendant la réponse, avec la mascotte qui écrit', async () => {
    await renderReply('Bien', 'streaming');

    expect(screen.getByText('Bien')).toBeOnTheScreen();
    expect(screen.queryByText('réfléchit…', { includeHiddenElements: true })).toBeNull();
    expect(mascot('ecrit')).toBeOnTheScreen();
    expect(queryMascot('reflechit')).toBeNull();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
    // L'en-tête dit ce que Murphy fait, pour les yeux seulement : le lecteur d'écran lit le
    // texte comme aujourd'hui.
    expect(statusHolder('écrit…').props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(screen.queryByText('écrit…')).toBeNull();
  });

  it('passe de « réfléchit » à « écrit » au premier texte, puis « content » à la fin', async () => {
    await render(<AssistantMessage content="" status="streaming" onCopy={jest.fn()} />);
    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy réfléchit')).toBeOnTheScreen();

    await screen.rerender(<AssistantMessage content="Bon" status="streaming" onCopy={jest.fn()} />);

    expect(mascot('ecrit')).toBeOnTheScreen();
    expect(queryMascot('reflechit')).toBeNull();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();

    await screen.rerender(
      <AssistantMessage content="Bonjour !" status="complete" onCopy={jest.fn()} />,
    );

    expect(mascot('content')).toBeOnTheScreen();
    expect(queryMascot('ecrit')).toBeNull();
    expect(screen.queryByText('écrit…')).toBeNull();
  });

  it.each([
    [
      'du premier texte pendant la réponse',
      <AssistantMessage key="a" content="" status="streaming" onCopy={jest.fn()} />,
      <AssistantMessage key="a" content="Bon" status="streaming" onCopy={jest.fn()} />,
    ],
    [
      'du premier texte pendant la reprise',
      <AssistantMessage key="a" content="Il faut du lait" status="retrying" onCopy={jest.fn()} />,
      <AssistantMessage key="a" content="Bon" status="streaming" onCopy={jest.fn()} />,
    ],
  ])(
    'reconstruit la vue native à la fin de l’attente : %s, sans garder l’étiquette native',
    async (_case, before, after) => {
      // La même clé extérieure aux deux rendus : le remontage vient bien du `key` de la cellule.
      await render(before);
      const cell = screen.getByTestId('assistant-message');

      await screen.rerender(after);

      // React Native ne retire pas la description d'accessibilité d'une vue déjà posée : la cellule
      // est démontée et reposée, pour que la nouvelle n'annonce plus « Murphy réfléchit ».
      expect(screen.getByTestId('assistant-message')).not.toBe(cell);
    },
  );

  it.each(['complete', 'interrupted'] as const)(
    'ne réfléchit plus une fois la réponse %s, même vide',
    async (status) => {
      await renderReply('', status);

      expect(mascot('content')).toBeOnTheScreen();
      expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
    },
  );

  it.each([
    ['vide', ''],
    ['avec du texte', 'Il faut du'],
  ])('une réponse en erreur, %s, montre Murphy « oups »', async (_case, content) => {
    await renderReply(content, 'error');

    expect(mascot('oups')).toBeOnTheScreen();
    expect(queryMascot('content')).toBeNull();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
    expectSilentMascot();
  });

  it('une réponse interrompue après du texte garde ce texte et le dit', async () => {
    await renderReply('Il faut du **lait**', 'interrupted');

    expect(screen.getByText('lait')).toBeOnTheScreen();
    expect(screen.getByText('Réponse interrompue.')).toBeOnTheScreen();
    // La mention fait partie du message : la cellule la lit avec le texte.
    expect(
      within(screen.getByTestId('assistant-message')).getByText('Réponse interrompue.'),
    ).toBeOnTheScreen();
    expect(mascot('content')).toBeOnTheScreen();
  });

  it('une réponse en erreur après du texte garde ce texte et dit qu’elle est interrompue', async () => {
    await renderReply('Il faut du lait', 'error');

    expect(screen.getByText('Il faut du lait')).toBeOnTheScreen();
    expect(screen.getByText('Réponse interrompue.')).toBeOnTheScreen();
    expect(screen.queryByText("Murphy n'a pas pu répondre.")).toBeNull();
  });

  it('pendant une reprise, Murphy réfléchit et l’ancien texte reste visible, sans mention', async () => {
    await renderReply('Il faut du **lait**', 'retrying');

    expect(screen.getByText('lait')).toBeOnTheScreen();
    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(queryMascot('content')).toBeNull();
    expect(screen.getByLabelText('Murphy réfléchit')).toBe(screen.getByTestId('assistant-message'));
    expectSilentMascot();
    // L'en-tête dit l'attente, pour les yeux ; la mention de l'ancienne réponse s'efface.
    expect(screen.getByText('réfléchit…', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.queryByText('Réponse interrompue.')).toBeNull();
    expect(screen.queryByText("Murphy n'a pas pu répondre.")).toBeNull();
  });

  it('pendant la reprise d’une réponse vide, Murphy réfléchit aussi', async () => {
    await renderReply('', 'retrying');

    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(screen.getByText('réfléchit…', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.queryByText("Murphy n'a pas pu répondre.")).toBeNull();
  });

  it.each(['complete', 'streaming'] as const)(
    'une réponse %s ne porte aucune mention',
    async (status) => {
      await renderReply('Bonjour', status);

      expect(screen.queryByText('Réponse interrompue.')).toBeNull();
      expect(screen.queryByText("Murphy n'a pas pu répondre.")).toBeNull();
    },
  );

  it('dessine la mascotte en petit, à la taille d’une ligne de nom', async () => {
    await renderReply('Bonjour');

    expect(mascot('content')).toHaveStyle({ width: 24, height: 24 });
  });

  it.each([
    ['error', "Murphy n'a pas pu répondre."],
    ['interrupted', 'Réponse interrompue.'],
  ] as const)('dit pourquoi une réponse %s est vide', async (status, text) => {
    await renderReply('', status);

    expect(screen.getByText(text)).toBeOnTheScreen();
  });

  it('garde les éléments déjà rendus quand le texte grandit, sans les recréer', async () => {
    await render(
      <AssistantMessage content={'Premier.\n\nSec'} status="streaming" onCopy={jest.fn()} />,
    );
    const first = screen.getByText('Premier.');

    await screen.rerender(
      <AssistantMessage content={'Premier.\n\nSecond.'} status="streaming" onCopy={jest.fn()} />,
    );

    expect(screen.getByText('Second.')).toBeOnTheScreen();
    expect(screen.getByText('Premier.')).toBe(first);
  });

  it('copie le texte brut sur un appui long', async () => {
    const onCopy = await renderReply('Du **gras**');

    await fireEvent(screen.getByTestId('assistant-message'), 'longPress');

    expect(onCopy).toHaveBeenCalledWith('Du **gras**');
  });

  it('ne propose pas de copier une réponse vide', async () => {
    const onCopy = await renderReply('', 'streaming');

    await fireEvent(screen.getByTestId('assistant-message'), 'longPress');

    expect(onCopy).not.toHaveBeenCalled();
  });

  it('rend les textes non sélectionnables, pour laisser l’appui long au message', async () => {
    await renderReply('Bonjour');

    expect(screen.getByText('Bonjour').props).toMatchObject({ selectable: false });
  });
});

/** The configs of the animations the code under test builds, as `Animated.timing` receives them. */
interface TimingConfig {
  toValue: number;
  duration: number;
}
type TimingCall = [value: unknown, config: TimingConfig];

/**
 * Records the values that the effects of the rendered code take care of, via their `setValue`.
 * The wrapped method keeps the original behaviour; `stop` puts it back.
 */
function watchSetValues(): { values: Animated.Value[]; stop: () => void } {
  const values: Animated.Value[] = [];
  const proto = Animated.Value.prototype as unknown as { setValue: (value: number) => void };
  const original = proto.setValue;
  proto.setValue = function (this: unknown, value: number) {
    const owner = this as Animated.Value;
    values.push(owner);
    original.call(owner, value);
  };
  return {
    values,
    stop: () => {
      proto.setValue = original;
    },
  };
}

describe('curseur de la réponse (#261)', () => {
  /** The caret that waits for the rest of the text, hidden from screen readers. */
  function caret() {
    return screen.getByTestId('reply-caret', { includeHiddenElements: true });
  }

  function queryCaret() {
    return screen.queryByTestId('reply-caret', { includeHiddenElements: true });
  }

  /** The values that this render's own effects take care of, via their `setValue`. */
  let ownValues: Animated.Value[];
  let stopWatching: () => void;
  let timingSpy: jest.SpyInstance;
  let loopSpy: jest.SpyInstance;

  beforeEach(() => {
    const watched = watchSetValues();
    ownValues = watched.values;
    stopWatching = watched.stop;
    timingSpy = jest.spyOn(Animated, 'timing');
    loopSpy = jest.spyOn(Animated, 'loop');
  });

  afterEach(() => {
    stopWatching();
    timingSpy.mockRestore();
    loopSpy.mockRestore();
  });

  it('clignote au bout du texte, tant que la réponse arrive', async () => {
    await renderReply('Bien', 'streaming');

    expect(caret()).toBeOnTheScreen();
    expect(loopSpy).toHaveBeenCalled();
    // Le clignotement est construit, par paliers (affiché, coupé franche, caché, coupé franche —
    // pas un fondu), sur une valeur qu'un effet de ce rendu prend soin : celle du curseur.
    const timings = timingSpy.mock.calls as unknown as TimingCall[];
    const blink = ownValues.find((value) =>
      timings.some(
        ([animated, config]) => animated === value && config.duration <= 1 && config.toValue === 0,
      ),
    );
    expect(blink).toBeInstanceOf(Animated.Value);
    expect(
      timings.some(
        ([animated, config]) => animated === blink && config.duration <= 1 && config.toValue === 1,
      ),
    ).toBe(true);
    // Le curseur est pour les yeux : le lecteur d'écran lit le texte comme aujourd'hui.
    expect(caret().props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
  });

  it('reste pendant qu’un outil travaille : la réponse continue', async () => {
    await render(
      <AssistantMessage
        content="Bien"
        status="streaming"
        activity={[{ label: 'cherche « crêpes »', state: 'running' }]}
        onCopy={jest.fn()}
      />,
    );

    expect(caret()).toBeOnTheScreen();
  });

  it.each(['complete', 'interrupted', 'error'] as const)(
    'disparaît une fois la réponse %s',
    async (status) => {
      await renderReply('Bien', status);

      expect(queryCaret()).toBeNull();
    },
  );

  it('n’attend rien quand il n’y a pas encore de texte, ni à la reprise', async () => {
    await renderReply('', 'streaming');
    expect(queryCaret()).toBeNull();

    await renderReply('Il faut du lait', 'retrying');
    expect(queryCaret()).toBeNull();
  });

  it('avec « mouvement réduit », reste affiché sans clignoter', async () => {
    const isReduceMotionEnabled = jest
      .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
      .mockResolvedValue(true);
    const stops: jest.Mock[] = [];
    loopSpy.mockImplementation(() => {
      const stop = jest.fn();
      stops.push(stop);
      return { start: jest.fn(), stop, reset: jest.fn() };
    });
    await renderReply('Bien', 'streaming');
    await act(async () => {
      await Promise.resolve();
    });

    expect(caret()).toBeOnTheScreen();
    // Une boucle lancée avant la réponse du système est arrêtée, et aucune autre ne part.
    expect(stops.every((stop) => stop.mock.calls.length > 0)).toBe(true);
    loopSpy.mockClear();
    await act(async () => {
      await Promise.resolve();
    });
    expect(loopSpy).not.toHaveBeenCalled();
    // The spy stays put: the mock of React Native loses the method if it is taken down.
    isReduceMotionEnabled.mockResolvedValue(false);
  });
});

describe('en-tête de l’attente (#261)', () => {
  /** The values that this render's own effects take care of, via their `setValue`. */
  let ownValues: Animated.Value[];
  let stopWatching: () => void;
  let timingSpy: jest.SpyInstance;
  let loopSpy: jest.SpyInstance;

  beforeEach(() => {
    const watched = watchSetValues();
    ownValues = watched.values;
    stopWatching = watched.stop;
    timingSpy = jest.spyOn(Animated, 'timing');
    loopSpy = jest.spyOn(Animated, 'loop');
  });

  afterEach(() => {
    stopWatching();
    timingSpy.mockRestore();
    loopSpy.mockRestore();
  });

  it('« réfléchit… » respire doucement, en boucle, sur sa propre opacité', async () => {
    await renderReply('', 'streaming');

    const status = screen.getByText('réfléchit…', { includeHiddenElements: true });
    expect(status).toBeOnTheScreen();
    expect(loopSpy).toHaveBeenCalled();
    // La respiration est construite, sur de longues secondes et jusqu'à 0,45 — pas un reflet,
    // une opacité —, sur une valeur qu'un effet de ce rendu prend soin : celle du « réfléchit… ».
    const timings = timingSpy.mock.calls as unknown as TimingCall[];
    const breath = ownValues.find((value) =>
      timings.some(
        ([animated, config]) =>
          animated === value && config.duration >= 1000 && config.toValue === 0.45,
      ),
    );
    expect(breath).toBeInstanceOf(Animated.Value);
  });

  it('« réfléchit… » tient sa propre vue, hors de tout Text : l’animation native vise une vue', async () => {
    await renderReply('', 'streaming');

    const status = screen.getByText('réfléchit…', { includeHiddenElements: true });
    for (let node = status.parent; node !== null; node = node.parent) {
      expect(node.type).not.toBe('Text');
    }
  });

  it('avec « mouvement réduit », « réfléchit… » ne respire plus', async () => {
    const isReduceMotionEnabled = jest
      .spyOn(AccessibilityInfo, 'isReduceMotionEnabled')
      .mockResolvedValue(true);
    const starts: jest.Mock[] = [];
    const stops: jest.Mock[] = [];
    loopSpy.mockImplementation(() => {
      const start = jest.fn();
      const stop = jest.fn();
      starts.push(start);
      stops.push(stop);
      return { start, stop, reset: jest.fn() };
    });
    await renderReply('', 'streaming');
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByText('réfléchit…', { includeHiddenElements: true })).toBeOnTheScreen();
    // Une boucle lancée avant la réponse du système est arrêtée, et aucune autre ne part. Les
    // points décalés n'ont pas encore démarré : leur attente est annulée avec leur séquence.
    const started = stops.filter((_stop, index) => (starts[index]?.mock.calls.length ?? 0) > 0);
    expect(started.length).toBeGreaterThan(0);
    expect(started.every((stop) => stop.mock.calls.length > 0)).toBe(true);
    loopSpy.mockClear();
    await act(async () => {
      await Promise.resolve();
    });
    expect(loopSpy).not.toHaveBeenCalled();
    // The spy stays put: the mock of React Native loses the method if it is taken down.
    isReduceMotionEnabled.mockResolvedValue(false);
  });
});

describe('« Réessayer » sous une réponse', () => {
  function retryButton() {
    return screen.getByRole('button', { name: 'Réessayer la réponse' });
  }

  it.each(['error', 'interrupted'] as const)(
    'une réponse %s propose « Réessayer », qui appelle onRetry',
    async (status) => {
      const onRetry = jest.fn();
      await render(
        <AssistantMessage content="" status={status} onCopy={jest.fn()} onRetry={onRetry} />,
      );

      expect(within(retryButton()).getByText('Réessayer')).toBeOnTheScreen();
      expect(retryButton()).toBeEnabled();
      await fireEvent.press(retryButton());

      expect(onRetry).toHaveBeenCalledTimes(1);
    },
  );

  it('le bouton est hors de la cellule, pour que le lecteur d’écran l’atteigne seul', async () => {
    await render(
      <AssistantMessage
        content="Il faut"
        status="interrupted"
        onCopy={jest.fn()}
        onRetry={jest.fn()}
      />,
    );

    expect(
      within(screen.getByTestId('assistant-message')).queryByRole('button', {
        name: 'Réessayer la réponse',
      }),
    ).toBeNull();
    expect(retryButton()).toBeOnTheScreen();
  });

  it('a une zone tactile d’au moins 44 px', async () => {
    await render(
      <AssistantMessage content="" status="error" onCopy={jest.fn()} onRetry={jest.fn()} />,
    );

    expect(retryButton()).toHaveStyle({ minHeight: MIN_TOUCH, minWidth: MIN_TOUCH });
    expect(
      StyleSheet.flatten(within(retryButton()).getByText('Réessayer').props['style'] as TextStyle),
    ).toMatchObject({ color: colors.accent });
  });

  it('sans onRetry, aucun bouton', async () => {
    await renderReply('', 'error');

    expect(screen.queryByRole('button', { name: 'Réessayer la réponse' })).toBeNull();
    expect(screen.queryByText('Réessayer')).toBeNull();
  });
});

describe('sources de la réponse', () => {
  const sources = [
    source(1, 'recettes.exemple.test', 'Recette fictive des crêpes'),
    source(2, 'villefictive.exemple.test', 'Les crêpes de Villefictive'),
  ];

  function pill() {
    return screen.getByRole('button', { name: '2 sources' });
  }

  it('une pastille sous le texte, hors de la cellule, pour que le lecteur d’écran l’atteigne seule', async () => {
    await render(
      <AssistantMessage
        content="Pâte [1], beurre [2]."
        status="complete"
        sources={sources}
        onCopy={jest.fn()}
      />,
    );

    expect(pill()).toBeOnTheScreen();
    expect(
      within(screen.getByTestId('assistant-message')).queryByTestId('sources-pill'),
    ).toBeNull();
  });

  describe('discussion citée', () => {
    const mixed = [
      conversationSource(1),
      source(2, 'recettes.exemple.test', 'Recette fictive des crêpes'),
    ];

    it('figure avec les pages web, dans la pastille, la liste et le texte', async () => {
      await render(
        <AssistantMessage
          content="Le far [1], la pâte [2]."
          status="complete"
          sources={mixed}
          sourcesExpanded
          onCopy={jest.fn()}
        />,
      );

      expect(screen.getByRole('button', { name: '2 sources' })).toBeOnTheScreen();
      expect(screen.getByText('Recette du far breton')).toBeOnTheScreen();
      expect(screen.getByText('Recette fictive des crêpes')).toBeOnTheScreen();
      expect(
        screen
          .queryAllByRole('button', { name: /^Source \d+ : / })
          .map((element) => String(element.props['accessibilityLabel'])),
      ).toEqual(['Source 1 : tes discussions', 'Source 2 : recettes.exemple.test']);
    });

    it('son numéro dans le texte la montre dans la liste, comme une page web', async () => {
      const onShowSource = jest.fn();
      await render(
        <AssistantMessage
          content="Le far [1]."
          status="complete"
          sources={mixed}
          onShowSource={onShowSource}
          onCopy={jest.fn()}
        />,
      );

      await fireEvent.press(screen.getByRole('button', { name: 'Source 1 : tes discussions' }));

      expect(onShowSource).toHaveBeenCalledWith(1);
      expect(screen.getByTestId('assistant-message').props['accessibilityActions']).toEqual([
        { name: 'source-1', label: 'Afficher la source 1' },
        { name: 'source-2', label: 'Afficher la source 2' },
      ]);
    });

    it('s’ouvre par `onOpenConversation`, et se montre supprimée d’après `deletedConversations`', async () => {
      const onOpenConversation = jest.fn();
      const { rerender } = await render(
        <AssistantMessage
          content="Le far [1]."
          status="complete"
          sources={mixed}
          sourcesExpanded
          onOpenConversation={onOpenConversation}
          onCopy={jest.fn()}
        />,
      );

      await fireEvent.press(screen.getByTestId('source-1'));
      expect(onOpenConversation).toHaveBeenCalledWith(conversationSource(1));

      await rerender(
        <AssistantMessage
          content="Le far [1]."
          status="complete"
          sources={mixed}
          sourcesExpanded
          onOpenConversation={onOpenConversation}
          deletedConversations={new Set([conversationSource(1).conversationId])}
          onCopy={jest.fn()}
        />,
      );
      expect(within(screen.getByTestId('source-1')).getByText('Discussion supprimée')).toBeTruthy();
    });
  });

  it('visible dès que le texte en cours cite une source, et avant « Réessayer »', async () => {
    await render(
      <AssistantMessage
        content="Pâte [1]"
        status="interrupted"
        sources={sources}
        onCopy={jest.fn()}
        onRetry={jest.fn()}
      />,
    );

    const tree = renderedTree();
    expect(tree.indexOf('sources-pill')).toBeGreaterThan(-1);
    expect(tree.indexOf('sources-pill')).toBeLessThan(tree.indexOf('Réessayer la réponse'));
  });

  it('la pastille demande à déplier la liste ; la liste suit l’état donné, même quand le texte grandit', async () => {
    const onCopy = jest.fn();
    const onToggleSources = jest.fn();
    await render(
      <AssistantMessage
        content="Pâte [1]"
        status="streaming"
        sources={sources}
        onCopy={onCopy}
        onToggleSources={onToggleSources}
      />,
    );
    expect(screen.queryByText('Les crêpes de Villefictive')).toBeNull();

    await fireEvent.press(pill());
    expect(onToggleSources).toHaveBeenCalledTimes(1);
    await screen.rerender(
      <AssistantMessage
        content="Pâte [1], beurre [2]."
        status="streaming"
        sources={sources}
        sourcesExpanded
        onCopy={onCopy}
        onToggleSources={onToggleSources}
      />,
    );

    expect(screen.getByText('Les crêpes de Villefictive')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('source-2'));
    expect(openURL).toHaveBeenCalledWith('https://villefictive.exemple.test/page');
  });

  describe('section « Sources » écrite par Murphy (#229)', () => {
    const repeated =
      'Pâte [1], beurre [2].\n\n**Sources :**\n- [1] Recette fictive des crêpes\n- [2]';

    it('est masquée quand elle ne fait que répéter les sources de la pastille', async () => {
      await render(
        <AssistantMessage
          content={repeated}
          status="complete"
          sources={sources}
          onCopy={jest.fn()}
        />,
      );

      expect(screen.queryByText(/Sources :/)).toBeNull();
      expect(screen.queryByText(/Recette fictive des crêpes/)).toBeNull();
      expect(screen.getByText(/Pâte/)).toBeOnTheScreen();
      expect(pill()).toBeOnTheScreen();
    });

    it('reste cachée pendant qu’elle s’écrit', async () => {
      await render(
        <AssistantMessage
          content={'Pâte [1], beurre [2].\n\n**Sources :**\n- [1] Rec'}
          status="streaming"
          sources={sources}
          onCopy={jest.fn()}
        />,
      );

      expect(screen.queryByText(/Sources/)).toBeNull();
      expect(screen.queryByText(/Rec/)).toBeNull();
    });

    it('est gardée quand elle dit autre chose', async () => {
      await render(
        <AssistantMessage
          content={'Pâte [1].\n\nSources :\n- [Wikipédia](https://fr.wikipedia.org/wiki/Crêpe)'}
          status="complete"
          sources={sources}
          onCopy={jest.fn()}
        />,
      );

      expect(screen.getByText(/Sources :/)).toBeOnTheScreen();
      expect(screen.getByText('Wikipédia')).toBeOnTheScreen();
    });

    it('part dans la copie : l’appui long copie le texte entier', async () => {
      const onCopy = jest.fn();
      await render(
        <AssistantMessage content={repeated} status="complete" sources={sources} onCopy={onCopy} />,
      );

      await fireEvent(screen.getByTestId('assistant-message'), 'longPress');

      expect(onCopy).toHaveBeenCalledWith(repeated);
    });
  });
});

describe('numéros des sources dans le texte', () => {
  const sources = [
    source(1, 'recettes.exemple.test', 'Recette fictive des crêpes'),
    source(2, 'villefictive.exemple.test', 'Les crêpes de Villefictive'),
    source(3, 'blog.exemple.test', 'Un blog de cuisine'),
  ];

  async function renderCited(content: string, cited: readonly Source[] = sources) {
    await render(
      <AssistantMessage content={content} status="complete" sources={cited} onCopy={jest.fn()} />,
    );
  }

  /** The numbers drawn in the text, as screen readers announce them. */
  function numbers(): string[] {
    return screen
      .queryAllByRole('button', { name: /^Source \d+ : / })
      .map((element) => String(element.props['accessibilityLabel']));
  }

  function number(n: number) {
    return screen.getByRole('button', { name: new RegExp(`^Source ${String(n)} : `) });
  }

  it('dessine chaque citation en numéro, lu « Source n : site »', async () => {
    await renderCited('Pâte [1], beurre [2].');

    expect(numbers()).toEqual([
      'Source 1 : recettes.exemple.test',
      'Source 2 : villefictive.exemple.test',
    ]);
    expect(number(1).props['accessibilityHint']).toBe(
      'Affiche la source dans la liste des sources',
    );
    // Le chiffre seul, sans crochets ; le texte autour reste du texte.
    expect(number(1)).toHaveTextContent('1', { exact: true });
    // Le parcours Maestro le vise par cet identifiant.
    expect(screen.getByTestId('citation-2')).toBe(number(2));
    expect(screen.getByTestId('assistant-message')).toHaveTextContent(/Pâte 1, beurre 2\.$/);
  });

  it('dessine le numéro en petite étiquette violette, comme la maquette', async () => {
    await renderCited('Pâte [1].');

    const badge = StyleSheet.flatten(number(1).props['style'] as ViewStyle) ?? {};
    expect(badge).toMatchObject({
      minWidth: 18,
      height: 18,
      paddingHorizontal: 4,
      marginLeft: 2,
      borderRadius: 5,
      backgroundColor: colors.accentDim,
    });
    // Un peu au-dessus de la ligne.
    expect(badge.transform).toEqual([{ translateY: -2 }]);
    const digit = StyleSheet.flatten(within(number(1)).getByText('1').props['style'] as TextStyle);
    expect(digit).toMatchObject({
      color: colors.accent,
      fontSize: 11,
      fontFamily: fontFamily.bold,
    });
  });

  it('étend la zone tactile du numéro sans empiéter sur la ligne voisine ni sur son voisin', async () => {
    await renderCited('Pâte [1][2].');

    // Les lignes sont espacées de 24 px : (24 - 18) / 2 au-dessus et au-dessous, pas plus, pour
    // qu'un numéro juste en dessous ne prenne jamais le toucher.
    // Les deux étiquettes sont séparées de 2 px : chacune n'en prend que la moitié.
    expect(number(1).props['hitSlop'] as Insets).toEqual({ top: 3, bottom: 3, left: 1, right: 1 });
  });

  it('un appui long sur un numéro copie le message, comme ailleurs dans la réponse', async () => {
    const onCopy = jest.fn();
    const onShowSource = jest.fn();
    await render(
      <AssistantMessage
        content="Pâte [1]."
        status="complete"
        sources={sources}
        onShowSource={onShowSource}
        onCopy={onCopy}
      />,
    );

    // Un vrai appui long, relâché ensuite : il ne doit pas aussi ouvrir la liste au relâcher.
    await userEvent.longPress(number(1));

    expect(onCopy).toHaveBeenCalledWith('Pâte [1].');
    expect(onShowSource).not.toHaveBeenCalled();
  });

  it('lit le site tel que le serveur l’envoie, en punycode s’il mélange les écritures', async () => {
    await renderCited('Pâte [1].', [source(1, 'xn--pple-43d.com', 'Une pomme')]);

    expect(numbers()).toEqual(['Source 1 : xn--pple-43d.com']);
  });

  it.each([
    ['côte à côte', 'Pâte [1][2].'],
    // `renumberCitations` réécrit un groupe en `[1][2]` ; le rendu le lit quand même en deux.
    ['en groupe', 'Pâte [1, 2].'],
  ])('dessine deux numéros pour deux sources %s', async (_case, content) => {
    await renderCited(content);

    expect(numbers()).toEqual([
      'Source 1 : recettes.exemple.test',
      'Source 2 : villefictive.exemple.test',
    ]);
  });

  it.each([
    ['en gras', 'Du **beurre [1]** fondu.'],
    ['en gras, seul', 'Du beurre **[1]**.'],
    ['en italique', 'Du *beurre [1]* fondu.'],
    ['barré', 'Du ~~beurre [1]~~ fondu.'],
    ['dans un titre', '# Crêpes [1]'],
    ['dans une liste', '- Pâte [1]'],
    ['dans une citation', '> Pâte [1]'],
  ])('dessine une citation %s', async (_case, content) => {
    await renderCited(content);

    expect(numbers()).toEqual(['Source 1 : recettes.exemple.test']);
  });

  it.each([
    ['du code en ligne', 'Écrire `tableau[1]` puis [2].', 'tableau[1]'],
    ['un bloc de code', '```\nconst a = b[1];\n```\n\nVoir [2].', 'const a = b[1];'],
  ])('laisse un numéro dans %s en code', async (_case, content, code) => {
    await renderCited(content);

    expect(numbers()).toEqual(['Source 2 : villefictive.exemple.test']);
    expect(screen.getByText(code)).toBeOnTheScreen();
  });

  it('laisse en texte un numéro neutralisé `\\[3]`', async () => {
    await renderCited('Pâte [1], année \\[3].');

    expect(numbers()).toEqual(['Source 1 : recettes.exemple.test']);
    expect(screen.getByTestId('assistant-message')).toHaveTextContent(/Pâte 1, année \[3\]\.$/);
  });

  it('laisse en texte un numéro sans source', async () => {
    await renderCited('Pâte [1], beurre [4], lait [1, 4].');

    expect(numbers()).toEqual(['Source 1 : recettes.exemple.test']);
    expect(screen.getByTestId('assistant-message')).toHaveTextContent(
      /Pâte 1, beurre \[4\], lait \[1, 4\]\.$/,
    );
  });

  it('n’affiche aucune pastille pour `&lsqb;1&rsqb;`, décodé en texte comme renumberCitations le lit', async () => {
    // Le texte arrive renuméroté. react-native-marked décode les références de caractères :
    // `renumberCitations` le sait et neutralise tout ce qui s’afficherait en citation.
    const reply = renumberCitations('Pâte [2][3]. Année &lsqb;1&rsqb; et [1&comma; 2].', sources);
    // Même avec toutes les sources sous la main, aucun numéro n’est dessiné.
    await renderCited(reply.text, sources);

    expect(numbers()).toEqual([]);
    expect(screen.getByTestId('assistant-message')).toHaveTextContent(
      /Pâte \[2\]\[3\]\. Année \[1\] et \[1, 2\]\.$/,
    );
  });

  it('sans source, aucun numéro', async () => {
    await renderCited('Pâte [1].', []);

    expect(numbers()).toEqual([]);
    expect(screen.getByText('Pâte [1].')).toBeOnTheScreen();
  });

  it.each([
    ['un lien', 'Voir [la recette [1]](https://evil.example).', 'la recette [1]'],
    ['un lien mis en forme', 'Voir [la **recette** [1]](https://evil.example).', 'la recette [1]'],
    ['un lien automatique', 'Voir <https://evil.example/a[1]>.', 'https://evil.example/a[1]'],
    ['une adresse nue', 'Voir https://evil.example/a[1] ici.', 'https://evil.example/a[1]'],
  ])('ne dessine aucun numéro dans %s, rendu en texte simple', async (_case, content, shown) => {
    await renderCited(content);

    expect(numbers()).toEqual([]);
    expect(screen.queryByRole('link')).toBeNull();
    expect(renderedTree()).not.toContain(ACCENT_COLOR);
    await fireEvent.press(screen.getByText(shown));
    expect(openURL).not.toHaveBeenCalled();
  });

  it.each([
    ['un numéro', '[1](https://evil.example)', '1'],
    ['un numéro entre crochets', '[[1]](https://evil.example)', '[1]'],
    ['un numéro en gras', '[**2**](https://evil.example)', '2'],
    ['un numéro entre parenthèses', '[(3)](https://evil.example)', '(3)'],
  ])(
    'rend en texte simple, sans adresse ni couleur, un lien qui montre %s',
    async (_case, content, shown) => {
      await renderCited(content);

      expect(numbers()).toEqual([]);
      expect(screen.queryByRole('link')).toBeNull();
      expect(renderedTree()).not.toContain('evil.example');
      expect(renderedTree()).not.toContain(ACCENT_COLOR);
      await fireEvent.press(screen.getByText(shown));
      expect(openURL).not.toHaveBeenCalled();
    },
  );

  it('garde un lien ordinaire à côté des numéros', async () => {
    await renderCited('Voir [la recette](https://example.com/crepes) [1].');

    expect(numbers()).toEqual(['Source 1 : recettes.exemple.test']);
    await fireEvent.press(screen.getByRole('link', { name: 'la recette' }));
    expect(openURL).toHaveBeenCalledWith('https://example.com/crepes');
  });

  it.each([
    ['dans du gras neutralisé', 'Du beurre **\\[3]**, pâte [2].'],
    ['dans un bloc HTML', 'Pâte [2].\n\n<div>[1]</div>'],
  ])('ne dessine aucun numéro %s', async (_case, content) => {
    await renderCited(content);

    expect(numbers()).toEqual(['Source 2 : villefictive.exemple.test']);
  });

  it('dessine un numéro entre deux balises HTML en ligne, comme renumberCitations le compte', async () => {
    // Le texte entre `<span>` et `</span>` est un jeton de texte : la pastille compte la source,
    // le texte montre son numéro. Les balises restent du texte.
    await renderCited('Voir <span>[1]</span>.');

    expect(numbers()).toEqual(['Source 1 : recettes.exemple.test']);
  });

  it.each([
    [
      'du gras',
      'Du **[1](https://evil.example)** fondu.',
      { fontFamily: fontFamily.bold, color: colors.text, fontStyle: 'normal' },
    ],
    [
      'un titre',
      '# Crêpes [2](https://evil.example)',
      { fontSize: fontSize.title, color: colors.textStrong },
    ],
    [
      'l’italique',
      'De l’*italique [1](https://evil.example)* ici.',
      { fontStyle: 'italic', color: colors.text },
    ],
    [
      'un texte barré',
      'Du ~~barré [2](https://evil.example)~~ ici.',
      { textDecorationLine: 'line-through', color: colors.textSecondary },
    ],
    [
      'un titre en italique',
      '## *Crêpes [1](https://evil.example)*',
      { fontStyle: 'italic', color: colors.textStrong },
    ],
  ])(
    'garde le style de %s autour d’un lien rendu en texte simple',
    async (_case, content, kept) => {
      await renderCited(content);

      const shown =
        StyleSheet.flatten(screen.getByText(/^[12]$/).props['style'] as TextStyle) ?? {};
      expect(shown).toMatchObject(kept);
      expect(shown.textDecorationLine).not.toBe('underline');
    },
  );

  it.each([
    ['seul', 'Voir [la **recette** ici](javascript:alert(1)).', { fontStyle: 'normal' }],
    ['en italique', 'Voir *[la **recette** ici](javascript:alert(1))*.', { fontStyle: 'italic' }],
  ])(
    'rend en texte simple, sans couleur ni soulignement, un lien mis en forme qui ne s’ouvre pas (%s)',
    async (_case, content, kept) => {
      await renderCited(content);

      expect(screen.queryByRole('link')).toBeNull();
      expect(renderedTree()).not.toContain(ACCENT_COLOR);
      expect(renderedTree()).not.toContain('"textDecorationLine":"underline"');
      for (const part of ['recette', 'ici']) {
        expect(textStyle(part)).toMatchObject({ ...kept, color: colors.text });
      }
      expect(textStyle('recette')).toMatchObject({ fontFamily: fontFamily.bold });
    },
  );

  it('propose au lecteur d’écran d’afficher chaque source depuis la cellule', async () => {
    const onShowSource = jest.fn();
    await render(
      <AssistantMessage
        content="Pâte [1], beurre [2]."
        status="complete"
        sources={sources.slice(0, 2)}
        onShowSource={onShowSource}
        onCopy={jest.fn()}
      />,
    );
    const cell = screen.getByTestId('assistant-message');

    // VoiceOver n'atteint pas les numéros dans la cellule groupée : elle porte une action par source.
    expect(cell.props['accessibilityActions']).toEqual([
      { name: 'source-1', label: 'Afficher la source 1' },
      { name: 'source-2', label: 'Afficher la source 2' },
    ]);
    await fireEvent(cell, 'accessibilityAction', { nativeEvent: { actionName: 'source-2' } });

    expect(onShowSource).toHaveBeenCalledWith(2);
    // Une autre action (celle du système, par exemple) n'affiche aucune source.
    await fireEvent(cell, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(onShowSource).toHaveBeenCalledTimes(1);
  });

  it('sans source, la cellule ne propose aucune action de source', async () => {
    await renderCited('Pâte [1].', []);

    expect(screen.getByTestId('assistant-message').props['accessibilityActions']).toBeUndefined();
  });

  it('ne dessine aucun numéro dans le texte d’une image', async () => {
    await renderCited('![[1]](https://example.com/a.png) Pâte [2].');

    expect(numbers()).toEqual(['Source 2 : villefictive.exemple.test']);
  });

  it('toucher un numéro donne son numéro, sans ouvrir de page', async () => {
    const onShowSource = jest.fn();
    await render(
      <AssistantMessage
        content="Pâte [1], beurre [2]."
        status="complete"
        sources={sources}
        onShowSource={onShowSource}
        onCopy={jest.fn()}
      />,
    );

    await fireEvent.press(number(2));

    // La cellule de la liste déplie les sources et met la 2 en évidence (MessageList).
    expect(onShowSource).toHaveBeenCalledWith(2);
    expect(openURL).not.toHaveBeenCalled();
  });

  it('passe à la liste la source à mettre en évidence', async () => {
    await render(
      <AssistantMessage
        content="Pâte [1], beurre [2]."
        status="complete"
        sources={sources}
        sourcesExpanded
        highlightedSource={2}
        onCopy={jest.fn()}
      />,
    );

    // Le style de la mise en évidence est vérifié avec CitedSources.
    expect(screen.getByTestId('source-2').props['accessibilityState']).toMatchObject({
      selected: true,
    });
  });

  it('sans cellule pour le tenir, toucher un numéro ne fait rien', async () => {
    await renderCited('Pâte [1].');

    await fireEvent.press(number(1));

    expect(screen.queryByTestId('source-1')).toBeNull();
    expect(openURL).not.toHaveBeenCalled();
  });

  it('suit le texte pendant la réponse : un numéro arrivé plus tard est dessiné', async () => {
    const onCopy = jest.fn();
    await render(
      <AssistantMessage
        content="Pâte [1]"
        status="streaming"
        sources={sources.slice(0, 1)}
        onCopy={onCopy}
      />,
    );
    expect(numbers()).toEqual(['Source 1 : recettes.exemple.test']);

    await screen.rerender(
      <AssistantMessage
        content="Pâte [1], beurre [2]"
        status="streaming"
        sources={sources.slice(0, 2)}
        onCopy={onCopy}
      />,
    );

    expect(numbers()).toEqual([
      'Source 1 : recettes.exemple.test',
      'Source 2 : villefictive.exemple.test',
    ]);
  });
});

describe('bulles d’outils (option B)', () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

  beforeEach(() => {
    announce.mockReset();
    announce.mockImplementation(() => undefined);
  });

  afterAll(() => {
    announce.mockRestore();
  });

  function running(label: string, tool?: string): ActivityStep {
    return tool === undefined ? { label, state: 'running' } : { label, state: 'running', tool };
  }

  function done(label: string, tool?: string): ActivityStep {
    return tool === undefined ? { label, state: 'done' } : { label, state: 'done', tool };
  }

  const searching = running('cherche « crêpes » sur internet');
  const searched = done('a cherché « crêpes » sur internet');
  const reading = running('lit la page recettes.exemple.test');
  const read = done('a lu la page recettes.exemple.test');

  type Props = Parameters<typeof AssistantMessage>[0];

  async function renderSteps(props: Partial<Props> & Pick<Props, 'activity'>) {
    await render(<AssistantMessage content="" status="streaming" onCopy={jest.fn()} {...props} />);
  }

  function stepsButton() {
    return screen.queryByTestId('steps-button');
  }

  describe('ligne d’état pendant un outil', () => {
    it('dit « Murphy », le libellé tel quel puis « … », sans numéro pour le premier outil', async () => {
      await renderSteps({ activity: [searching] });

      expect(screen.getByText('Murphy cherche « crêpes » sur internet…')).toBeOnTheScreen();
      expect(screen.queryByText(/étape/)).toBeNull();
      // La ligne d'état remplace les points de l'attente.
      expect(screen.queryByText('…', { includeHiddenElements: true })).toBeNull();
      expect(stepsButton()).toBeNull();
    });

    it('ajoute « · étape n » à partir du 2ᵉ outil', async () => {
      await renderSteps({ activity: [searched, reading] });

      expect(
        screen.getByText('Murphy lit la page recettes.exemple.test… · étape 2'),
      ).toBeOnTheScreen();
    });

    it('deux outils en cours : montre le plus ancien', async () => {
      await renderSteps({ activity: [searched, reading, running('regarde la météo')] });

      expect(screen.getByText(/^Murphy lit la page/)).toBeOnTheScreen();
      expect(screen.queryByText(/météo/)).toBeNull();
    });

    it('la cellule s’annonce par l’outil en cours, au lieu de « Murphy réfléchit »', async () => {
      await renderSteps({ activity: [searching] });

      expect(screen.getByLabelText('Murphy cherche « crêpes » sur internet')).toBe(
        screen.getByTestId('assistant-message'),
      );
      expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
      expectSilentMascot();
    });

    it('après du texte, la cellule lit l’outil en cours puis le texte, sans rien cacher', async () => {
      await renderSteps({ content: 'Il faut du **lait**.', activity: [searched, reading] });

      const cell = screen.getByTestId('assistant-message');
      // Sans libellé imposé, le lecteur d'écran lit ce que la cellule contient : l'en-tête avec
      // l'outil en cours, puis le texte déjà écrit.
      expect(cell.props['accessibilityLabel']).toBeUndefined();
      expect(
        within(cell).getByText('Murphy lit la page recettes.exemple.test… · étape 2'),
      ).toBeOnTheScreen();
      expect(within(cell).getByText('lait')).toBeOnTheScreen();
      expect(mascot('travaille')).toBeOnTheScreen();
    });

    it('pendant une reprise, comme « réfléchit », la cellule dit l’outil au lieu de l’ancien texte', async () => {
      await renderSteps({ content: 'Ancien texte', status: 'retrying', activity: [searching] });

      expect(screen.getByLabelText('Murphy cherche « crêpes » sur internet')).toBe(
        screen.getByTestId('assistant-message'),
      );
    });

    it('la date et l’heure ne s’y montrent pas, mais comptent dans le numéro des étapes', async () => {
      await renderSteps({ activity: [running('regarde la date et l’heure', 'datetime')] });
      expect(screen.queryByText(/date/)).toBeNull();
      expect(screen.getByLabelText('Murphy travaille')).toBe(
        screen.getByTestId('assistant-message'),
      );
      // L'en-tête non plus : la mascotte travaille, elle ne réfléchit pas (#261).
      expect(screen.queryByText('réfléchit…', { includeHiddenElements: true })).toBeNull();

      await renderSteps({
        activity: [
          done('a regardé la date et l’heure', 'datetime'),
          running('cherche', 'web_search'),
        ],
      });
      expect(screen.getByText('Murphy cherche… · étape 2')).toBeOnTheScreen();
    });

    it('pendant une reprise, l’ancien texte reste sous la ligne d’état', async () => {
      await renderSteps({ content: 'Ancien texte', status: 'retrying', activity: [searching] });

      expect(screen.getByText('Murphy cherche « crêpes » sur internet…')).toBeOnTheScreen();
      expect(screen.getByText('Ancien texte')).toBeOnTheScreen();
      expect(mascot('travaille')).toBeOnTheScreen();
    });

    it('relue du serveur, une bulle encore en cours ne fait plus travailler Murphy', async () => {
      await renderSteps({ content: 'Voici.', status: 'complete', activity: [searching] });

      expect(screen.queryByText(/^Murphy cherche/)).toBeNull();
      expect(mascot('content')).toBeOnTheScreen();
      expect(stepsButton()).toBeOnTheScreen();
    });
  });

  describe('mascotte', () => {
    it('travaille pendant un outil, un accessoire à la main', async () => {
      await renderSteps({ activity: [searching], draw: 0 });

      expect(mascot('travaille')).toBeOnTheScreen();
      expect(queryMascot('reflechit')).toBeNull();
      // Sans nom d'outil (bulle enregistrée avant qu'il soit gardé) : un accessoire générique.
      expect(
        screen.getByTestId('murphy-accessory-gear', { includeHiddenElements: true }),
      ).toBeOnTheScreen();
    });

    it.each([0, 0.3, 0.6, 0.99])(
      'pour un outil d’un service (nom avec « __ »), toujours la clé, tirage %d (#480)',
      async (draw) => {
        await renderSteps({
          activity: [
            running('utilise notes_search (Notes de test)', 'notes_de_test__notes_search'),
          ],
          draw,
        });

        expect(
          screen.getByTestId('murphy-accessory-wrench', { includeHiddenElements: true }),
        ).toBeOnTheScreen();
        expect(screen.getByText('Murphy utilise notes_search (Notes de test)…')).toBeOnTheScreen();
      },
    );

    it.each([
      [0, 'binoculars'],
      [0.6, 'magnifier'],
    ] as const)('pour une recherche, le tirage %d donne %s', async (draw, accessory) => {
      await renderSteps({ activity: [running('cherche', 'web_search')], draw });

      expect(
        screen.getByTestId(`murphy-accessory-${accessory}`, { includeHiddenElements: true }),
      ).toBeOnTheScreen();
    });

    it.each([0, 0.6])(
      'travaille aussi pendant la date et l’heure, montre ou sablier à la main (tirage %d)',
      async (draw) => {
        await renderSteps({ activity: [running('regarde l’heure', 'datetime')], draw });

        expect(mascot('travaille')).toBeOnTheScreen();
        const accessory = screen.getByTestId(/^murphy-accessory-/, { includeHiddenElements: true });
        expect(ACCESSORIES.time.map((name) => `murphy-accessory-${name}`)).toContain(
          accessory.props['testID'],
        );
        // La ligne d'état reste muette : l'outil est trop rapide.
        expect(screen.queryByText(/heure/)).toBeNull();
      },
    );

    it('deux recherches séparées par la date et l’heure n’ont pas le même accessoire', async () => {
      const accessory = (): unknown =>
        screen.getByTestId(/^murphy-accessory-/, { includeHiddenElements: true }).props['testID'];
      await renderSteps({ activity: [running('cherche', 'web_search')], draw: 0 });
      const first = accessory();

      await renderSteps({
        activity: [
          done('a cherché', 'web_search'),
          done('a regardé l’heure', 'datetime'),
          running('cherche encore', 'web_search'),
        ],
        draw: 0,
      });

      expect(accessory()).not.toBe(first);
    });

    it('réfléchit entre deux outils sans texte, puis écrit au premier texte', async () => {
      await renderSteps({ activity: [searched] });
      expect(mascot('reflechit')).toBeOnTheScreen();
      expect(screen.getByText('réfléchit…', { includeHiddenElements: true })).toBeOnTheScreen();

      await renderSteps({ content: 'Voici', activity: [searched] });
      expect(mascot('ecrit')).toBeOnTheScreen();
    });

    it('a eu un souci quand la réponse est en erreur, même avec des outils', async () => {
      await renderSteps({ status: 'error', activity: [searched] });

      expect(mascot('oups')).toBeOnTheScreen();
    });
  });

  describe('bouton « N étapes »', () => {
    it('après la réponse : « 3 étapes », replié, hors de la cellule', async () => {
      await renderSteps({
        content: 'Voici.',
        status: 'complete',
        activity: [searched, read, read],
      });

      const button = screen.getByRole('button', { name: '3 étapes de Murphy' });
      expect(button.props['accessibilityState']).toMatchObject({ expanded: false });
      expect(
        within(screen.getByTestId('assistant-message')).queryByTestId('steps-button'),
      ).toBeNull();
      expect(screen.queryByText('Ce que Murphy a fait')).toBeNull();
      expect(screen.getByText('Murphy')).toBeOnTheScreen();
    });

    it('se montre dès le texte arrivé quand plus aucun outil ne tourne', async () => {
      await renderSteps({ content: 'Voici', activity: [searched] });

      expect(screen.getByRole('button', { name: '1 étape de Murphy' })).toBeOnTheScreen();
    });

    it('se pose à côté de la pastille des sources', async () => {
      await renderSteps({
        content: 'Voici [1].',
        status: 'complete',
        sources: [source(1, 'recettes.exemple.test')],
        activity: [searched],
      });

      const row = screen.getByTestId('sources-row');
      expect(within(row).getByTestId('sources-pill')).toBeOnTheScreen();
      expect(within(row).getByTestId('steps-button')).toBeOnTheScreen();
    });

    it('demande à déplier « Ce que Murphy a fait » ; la liste suit l’état donné', async () => {
      const onToggleSteps = jest.fn();
      await renderSteps({
        content: 'Voici.',
        status: 'complete',
        activity: [searched, read],
        onToggleSteps,
      });
      await fireEvent.press(screen.getByRole('button', { name: '2 étapes de Murphy' }));
      expect(onToggleSteps).toHaveBeenCalledTimes(1);

      await renderSteps({
        content: 'Voici.',
        status: 'complete',
        activity: [searched, read],
        stepsExpanded: true,
      });

      expect(screen.getByText('Ce que Murphy a fait')).toBeOnTheScreen();
      expect(screen.getByText('A lu la page recettes.exemple.test')).toBeOnTheScreen();
    });

    it('dit l’échec : « dont 1 en échec »', async () => {
      await renderSteps({
        content: 'Je réponds de mémoire.',
        status: 'complete',
        activity: [{ label: 'n’a pas pu chercher « crêpes » sur internet', state: 'failed' }],
      });

      expect(
        screen.getByRole('button', { name: '1 étape de Murphy, dont 1 en échec' }),
      ).toBeOnTheScreen();
    });

    it('une réponse interrompue avec des outils garde le bouton et sa note', async () => {
      await renderSteps({
        content: 'Il faut',
        status: 'interrupted',
        activity: [searched, { label: 'lit la page', state: 'cancelled' }],
      });

      expect(screen.getByRole('button', { name: '2 étapes de Murphy' })).toBeOnTheScreen();
      expect(screen.getByText('Réponse interrompue.')).toBeOnTheScreen();
    });

    it('ne redessine pas la rangée sous la réponse quand rien n’y change', async () => {
      const props = {
        content: 'Voici.',
        status: 'complete',
        activity: [searched],
      } as const;
      await render(<AssistantMessage {...props} onCopy={jest.fn()} />);
      mockCitedSourcesRender.mockClear();

      // Une autre fonction de copie redessine la réponse, pas sa rangée.
      await screen.rerender(<AssistantMessage {...props} onCopy={jest.fn()} />);

      expect(mockCitedSourcesRender).not.toHaveBeenCalled();
    });

    it('un message sans outil n’a ni ligne d’état ni bouton', async () => {
      await renderSteps({ content: 'Voici.', status: 'complete', activity: undefined });

      expect(stepsButton()).toBeNull();
      expect(screen.getByText('Murphy')).toBeOnTheScreen();
    });
  });

  describe('annonces au lecteur d’écran', () => {
    async function show(activity: ActivityStep[]) {
      await screen.rerender(
        <AssistantMessage content="" status="streaming" onCopy={jest.fn()} activity={activity} />,
      );
    }

    it('annonce poliment le début de chaque outil, pas son résultat', async () => {
      await renderSteps({ activity: [] });
      expect(announce).not.toHaveBeenCalled();

      await show([searching]);
      expect(announce).toHaveBeenLastCalledWith('Murphy cherche « crêpes » sur internet', {
        queue: true,
      });
      await show([searched]);
      await show([searched]);
      expect(announce).toHaveBeenCalledTimes(1);

      await show([searched, reading]);
      expect(announce).toHaveBeenLastCalledWith('Murphy lit la page recettes.exemple.test', {
        queue: true,
      });
      expect(announce).toHaveBeenCalledTimes(2);
    });

    it('annonce un échec', async () => {
      await renderSteps({ activity: [searching] });
      announce.mockClear();

      await show([{ label: 'n’a pas pu chercher « crêpes » sur internet', state: 'failed' }]);

      expect(announce).toHaveBeenCalledTimes(1);
      expect(announce).toHaveBeenCalledWith('Murphy n’a pas pu chercher « crêpes » sur internet', {
        queue: true,
      });
    });

    it('une reprise annonce son propre échec, même à la place d’un ancien', async () => {
      const failure: ActivityStep = { label: 'n’a pas pu chercher', state: 'failed' };
      await render(
        <AssistantMessage
          content="Ancien texte"
          status="retrying"
          onCopy={jest.fn()}
          activity={[failure]}
        />,
      );
      expect(announce).not.toHaveBeenCalled();

      await screen.rerender(
        <AssistantMessage
          content="Ancien texte"
          status="retrying"
          onCopy={jest.fn()}
          activity={[{ ...failure, toolCallId: 'appel-1' }]}
        />,
      );

      expect(announce).toHaveBeenCalledTimes(1);
      expect(announce).toHaveBeenCalledWith('Murphy n’a pas pu chercher', { queue: true });
    });

    it('une réponse relue puis reprise ne redit pas son ancien échec', async () => {
      // Relue du serveur, chaque bulle est un nouvel objet, sans identifiant d'appel.
      const failure = (): ActivityStep => ({ label: 'n’a pas pu chercher', state: 'failed' });
      const show = async (status: 'interrupted' | 'retrying', activity: ActivityStep[]) => {
        await screen.rerender(
          <AssistantMessage
            content="Il faut"
            status={status}
            onCopy={jest.fn()}
            activity={activity}
          />,
        );
      };
      await render(
        <AssistantMessage
          content="Il faut"
          status="interrupted"
          onCopy={jest.fn()}
          activity={[failure()]}
        />,
      );
      await show('interrupted', [failure()]);

      await show('retrying', [failure()]);

      expect(announce).not.toHaveBeenCalled();
    });

    it('une reprise annonce son premier outil, même au numéro du dernier outil annoncé', async () => {
      await renderSteps({ activity: [] });
      const call = (label: string, toolCallId: string): ActivityStep => ({
        ...running(label),
        toolCallId,
      });
      await show([call('cherche', 'appel-1')]);
      await screen.rerender(
        <AssistantMessage
          content=""
          status="interrupted"
          onCopy={jest.fn()}
          activity={[{ label: 'cherche', state: 'cancelled', toolCallId: 'appel-1' }]}
        />,
      );
      announce.mockClear();

      await show([call('cherche encore', 'appel-2')]);

      expect(announce).toHaveBeenCalledTimes(1);
      expect(announce).toHaveBeenCalledWith('Murphy cherche encore', { queue: true });
    });

    it('une cellule reprise par un autre message ne dit pas ce qu’elle montre déjà', async () => {
      await render(
        <AssistantMessage
          messageKey="a1"
          content=""
          status="streaming"
          onCopy={jest.fn()}
          activity={[running('cherche')]}
        />,
      );

      await screen.rerender(
        <AssistantMessage
          messageKey="a9"
          content=""
          status="streaming"
          onCopy={jest.fn()}
          activity={[{ label: 'n’a pas pu lire la page', state: 'failed' }, running('cherche')]}
        />,
      );

      expect(announce).not.toHaveBeenCalled();
    });

    it('n’annonce rien à la relecture d’une réponse finie', async () => {
      await renderSteps({
        content: 'Voici.',
        status: 'complete',
        activity: [searching, { label: 'n’a pas pu lire la page', state: 'failed' }],
      });

      expect(announce).not.toHaveBeenCalled();
    });
  });
});

describe('ligne « Murphy a retenu »', () => {
  const remembered = {
    id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000001',
    kind: 'saved' as const,
    factId: '3f1c2b4a-5d6e-4f70-8a9b-000000000001',
    text: 'Habite à Annecy',
    undone: false,
  };
  const actions = {
    findFact: jest.fn(),
    correct: jest.fn(),
    remove: jest.fn(),
    undo: jest.fn(),
  };
  const LINE = 'Murphy a retenu : Habite à Annecy';

  it('se place après les sources et « N étapes », hors de la cellule, avant « Réessayer »', async () => {
    await render(
      <AssistantMessage
        content="Un marché le samedi [1]."
        status="interrupted"
        sources={[source(1, 'ville.exemple.test')]}
        activity={[{ label: 'a cherché « marché »', state: 'done' }]}
        memory={[remembered]}
        memoryActions={actions}
        onCopy={jest.fn()}
        onRetry={jest.fn()}
      />,
    );

    const line = screen.getByRole('button', { name: LINE });
    expect(
      within(screen.getByTestId('assistant-message')).queryByRole('button', { name: LINE }),
    ).toBeNull();
    const tree = renderedTree();
    expect(tree.indexOf('sources-pill')).toBeLessThan(tree.indexOf(LINE));
    expect(tree.indexOf('steps-button')).toBeLessThan(tree.indexOf(LINE));
    expect(tree.indexOf(LINE)).toBeLessThan(tree.indexOf('Réessayer la réponse'));
    expect(line).toBeOnTheScreen();
  });

  it('arrive pendant la réponse, puis est dite poliment à sa fin', async () => {
    const polite = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
    polite.mockClear();
    const reply = (status: 'streaming' | 'complete', memory: (typeof remembered)[]) => (
      <AssistantMessage
        messageKey="a1"
        content="Noté."
        status={status}
        memory={memory}
        memoryActions={actions}
        onCopy={jest.fn()}
      />
    );
    await render(reply('streaming', []));
    await screen.rerender(reply('streaming', [remembered]));

    expect(screen.getByRole('button', { name: LINE })).toBeOnTheScreen();
    expect(polite).not.toHaveBeenCalledWith(LINE, { queue: true });

    await screen.rerender(reply('complete', [remembered]));

    expect(polite).toHaveBeenCalledWith(LINE, { queue: true });
  });

  it('une cellule recyclée pour une autre réponse ne dit pas la ligne de celle-ci', async () => {
    const polite = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
    polite.mockClear();
    const reply = (
      messageKey: string,
      status: 'streaming' | 'complete',
      memory: (typeof remembered)[],
    ) => (
      <AssistantMessage
        messageKey={messageKey}
        content="Noté."
        status={status}
        memory={memory}
        memoryActions={actions}
        onCopy={jest.fn()}
      />
    );
    await render(reply('a1', 'streaming', []));

    await screen.rerender(reply('a2', 'complete', [remembered]));

    expect(polite).not.toHaveBeenCalledWith(LINE, { queue: true });
  });
});

describe('cartes des listes (#277)', () => {
  const added = listCard('added', 'Courses', [{ text: 'Lait' }, { text: '6 œufs' }]);

  /** The last step of the lists tool: its card comes with its result, or not (a refusal). */
  function listsDone(
    label: string,
    card?: ListToolResult,
    state: 'done' | 'failed' = 'done',
  ): ActivityStep {
    return { tool: 'lists', label, state, ...(card !== undefined && { list: card }) };
  }

  it('montre la carte de l’action sous la réponse, et pas sa bulle', async () => {
    await render(
      <AssistantMessage
        content="C'est noté, il y a maintenant 4 choses sur ta liste de courses."
        status="complete"
        onCopy={jest.fn()}
        activity={[listsDone('a ajouté des éléments à « Courses »', added)]}
      />,
    );

    expect(screen.getByText('Courses · ajouté')).toBeOnTheScreen();
    expect(screen.getByText('Lait, 6 œufs')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: /^Voir la liste / })).toBeOnTheScreen();
    // La carte remplace la bulle : rien à compter, pas de « N étapes ».
    expect(screen.queryByTestId('steps-button')).toBeNull();
  });

  it('la carte se montre dès le résultat de l’outil, pendant la réponse', async () => {
    await render(
      <AssistantMessage
        content=""
        status="streaming"
        onCopy={jest.fn()}
        activity={[listsDone('a ajouté des éléments à « Courses »', added)]}
      />,
    );

    expect(screen.getByText('Courses · ajouté')).toBeOnTheScreen();
  });

  it('avec un autre outil : la recherche compte et se liste, la carte des listes remplace sa bulle', async () => {
    await render(
      <AssistantMessage
        content="Voilà."
        status="complete"
        onCopy={jest.fn()}
        stepsExpanded
        activity={[
          { tool: 'web_search', label: 'a cherché « crêpes » sur internet', state: 'done' },
          listsDone('a ajouté des éléments à « Courses »', added),
        ]}
      />,
    );

    expect(screen.getByText('1 étape')).toBeOnTheScreen();
    const labels = screen
      .getAllByTestId('step-label')
      .map((row) => row.props['children'] as string);
    expect(labels).toEqual(['A cherché « crêpes » sur internet']);
    expect(screen.getByText('Courses · ajouté')).toBeOnTheScreen();
  });

  it('un échec des listes n’a pas de carte : sa bulle reste, en échec', async () => {
    await render(
      <AssistantMessage
        content="Je n'ai pas réussi."
        status="complete"
        onCopy={jest.fn()}
        activity={[listsDone("n'a pas pu ajouter d'éléments à « Courses »", undefined, 'failed')]}
      />,
    );

    expect(screen.getByText('1 étape · 1 échec')).toBeOnTheScreen();
    expect(screen.queryByText('Courses · ajouté')).toBeNull();
  });

  it('une action de création et une action d’ajout : deux cartes, dans l’ordre des appels', async () => {
    await render(
      <AssistantMessage
        content="Voilà."
        status="complete"
        onCopy={jest.fn()}
        activity={[
          listsDone('a créé la liste « Courses »', listCard('created', 'Courses')),
          listsDone(
            'a ajouté des éléments à « Courses »',
            listCard('added', 'Courses', [{ text: 'Lait' }]),
          ),
        ]}
      />,
    );

    const cards = screen
      .getAllByTestId(/^list-card-\d+$/)
      .map((key) => key.props['children'] as string);
    expect(cards).toEqual(['Courses · créée', 'Courses · ajouté']);
  });
});

describe('cartes des rappels et des minuteurs (#283)', () => {
  it('montre les cartes sous la réponse, dans l’ordre des outils, et pas leurs bulles', async () => {
    await render(
      <AssistantMessage
        content="C'est fait, je te le rappellerai chaque lundi."
        status="complete"
        onCopy={jest.fn()}
        stepsExpanded
        activity={[
          { tool: 'web_search', label: 'a cherché « pâtes » sur internet', state: 'done' },
          {
            tool: 'reminders',
            label: 'a créé le rappel « Sortir les poubelles »',
            state: 'done',
            reminder: reminderCard(),
          },
          { tool: 'timers', label: 'a lancé un minuteur', state: 'done', timer: timerCard() },
        ]}
      />,
    );

    expect(screen.getByTestId('reminder-card-1')).toHaveTextContent(/Sortir les poubelles/);
    expect(screen.getByTestId('reminder-card-2')).toHaveTextContent(/^Minuteur/);
    // Les cartes remplacent leurs bulles : seule la recherche compte.
    expect(screen.getByText('1 étape')).toBeOnTheScreen();
    const labels = screen
      .getAllByTestId('step-label')
      .map((row) => row.props['children'] as string);
    expect(labels).toEqual(['A cherché « pâtes » sur internet']);
  });

  it('un rappel refusé n’a pas de carte : sa bulle reste, en échec', async () => {
    await render(
      <AssistantMessage
        content="Je n'ai pas pu."
        status="complete"
        onCopy={jest.fn()}
        activity={[{ tool: 'reminders', label: "n'a pas pu créer le rappel", state: 'failed' }]}
      />,
    );

    expect(screen.getByText('1 étape · 1 échec')).toBeOnTheScreen();
    expect(screen.queryByTestId('reminder-cards')).toBeNull();
  });
});

describe('cartes des mails (#441)', () => {
  it('montre la carte du mail sous la réponse, à la place de sa bulle', async () => {
    await render(
      <AssistantMessage
        content="Menuiserie Exemple t’a envoyé le devis."
        status="complete"
        onCopy={jest.fn()}
        stepsExpanded
        activity={[
          { tool: 'gmail_search', label: 'a cherché « devis » dans tes mails', state: 'done' },
          {
            tool: 'gmail_show',
            label: 'a montré le mail',
            state: 'done',
            mail: mailShowCard(),
          },
        ]}
      />,
    );

    expect(screen.getByTestId('mail-card-1')).toHaveTextContent(/Devis cuisine/);
    // La carte remplace sa bulle : seule la recherche compte.
    expect(screen.getByText('1 étape')).toBeOnTheScreen();
    const labels = screen
      .getAllByTestId('step-label')
      .map((row) => row.props['children'] as string);
    expect(labels).toEqual(['A cherché « devis » dans tes mails']);
  });

  it('une carte refusée n’a pas de carte : sa bulle reste, en échec', async () => {
    await render(
      <AssistantMessage
        content="Je n'ai pas pu."
        status="complete"
        onCopy={jest.fn()}
        activity={[{ tool: 'gmail_show', label: "n'a pas pu montrer les mails", state: 'failed' }]}
      />,
    );

    expect(screen.getByText('1 étape · 1 échec')).toBeOnTheScreen();
    expect(screen.queryByTestId('mail-cards')).toBeNull();
  });
});

describe('carte d’action', () => {
  const remembered = {
    id: '6a7b8c9d-0e1f-4a2b-8c3d-000000000001',
    kind: 'saved' as const,
    factId: '3f1c2b4a-5d6e-4f70-8a9b-000000000001',
    text: 'Habite à Annecy',
    undone: false,
  };
  const memoryActions = {
    findFact: jest.fn(),
    correct: jest.fn(),
    remove: jest.fn(),
    undo: jest.fn(),
  };
  const handlers = { confirm: jest.fn(), cancel: jest.fn(), edit: jest.fn(), review: jest.fn() };

  it('se place après les sources, les étapes et la ligne mémoire, hors de la cellule, avant « Réessayer »', async () => {
    await render(
      <AssistantMessage
        content="Je te propose cette issue [1]."
        status="interrupted"
        sources={[source(1, 'ville.exemple.test')]}
        activity={[{ label: 'a cherché « marché »', state: 'done' }]}
        memory={[remembered]}
        memoryActions={memoryActions}
        actions={[issueAction()]}
        actionHandlers={handlers}
        onCopy={jest.fn()}
        onRetry={jest.fn()}
      />,
    );

    expect(within(screen.getByTestId('assistant-message')).queryByTestId('action-card')).toBeNull();
    const tree = renderedTree();
    const card = tree.indexOf('"testID":"action-card"');
    expect(card).toBeGreaterThan(-1);
    expect(tree.indexOf('sources-pill')).toBeLessThan(card);
    expect(tree.indexOf('steps-button')).toBeLessThan(card);
    expect(tree.indexOf('Murphy a retenu : Habite à Annecy')).toBeLessThan(card);
    expect(card).toBeLessThan(tree.indexOf('Réessayer la réponse'));
  });

  it('une cellule recyclée pour une autre réponse ne dit pas l’état de sa carte', async () => {
    const polite = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
    polite.mockClear();
    const reply = (messageKey: string, action: ReturnType<typeof issueAction>) => (
      <AssistantMessage
        messageKey={messageKey}
        content="Je te propose cette issue."
        status="complete"
        actions={[action]}
        actionHandlers={handlers}
        onCopy={jest.fn()}
      />
    );
    await render(reply('a1', issueAction()));

    await screen.rerender(reply('a2', issueAction({ state: 'cancelled' })));

    expect(screen.getByTestId('action-line')).toBeOnTheScreen();
    expect(polite).not.toHaveBeenCalled();
  });

  it('montre la décision en cours d’envoi tenue par le store, même quand la clé change', async () => {
    const reply = (messageKey: string) => (
      <AssistantMessage
        messageKey={messageKey}
        content="Je te propose cette issue."
        status="complete"
        actions={[issueAction()]}
        actionHandlers={handlers}
        sendingActions={{ [ACTION_ID]: 'confirm' }}
        onCopy={jest.fn()}
      />
    );
    await render(reply('local-reply-1'));
    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Création sur GitHub…');

    // La réponse reçoit l’identifiant du serveur : la carte est montée de nouveau.
    await screen.rerender(reply('9f8e7d6c-5b4a-4392-8170-000000000001'));

    expect(screen.getByTestId('action-card-status')).toHaveTextContent('Création sur GitHub…');
    expect(screen.getByRole('button', { name: 'Créer l’issue' })).toBeDisabled();
  });

  it('ne montre aucune carte sans action, ni sans ce qu’elle fait', async () => {
    await render(
      <AssistantMessage
        content="Bonjour."
        status="complete"
        actionHandlers={handlers}
        onCopy={jest.fn()}
      />,
    );
    expect(screen.queryByTestId('action-card')).toBeNull();

    await screen.rerender(
      <AssistantMessage
        content="Bonjour."
        status="complete"
        actions={[issueAction()]}
        onCopy={jest.fn()}
      />,
    );
    expect(screen.queryByTestId('action-card')).toBeNull();
  });
});

describe('ligne d’état « Murphy regarde ta photo… »', () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

  beforeEach(() => {
    announce.mockReset();
    announce.mockImplementation(() => undefined);
  });

  afterAll(() => {
    announce.mockRestore();
  });

  type Props = Parameters<typeof AssistantMessage>[0];

  function reply(props: Partial<Props> = {}) {
    return (
      <AssistantMessage
        messageKey="r1"
        content=""
        status="streaming"
        photoCount={1}
        onCopy={jest.fn()}
        {...props}
      />
    );
  }

  it('une photo : « Murphy regarde ta photo… » tant que rien n’est arrivé, Murphy réfléchit', async () => {
    await render(reply());

    expect(screen.getByText('Murphy regarde ta photo…')).toBeOnTheScreen();
    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy regarde ta photo')).toBe(
      screen.getByTestId('assistant-message'),
    );
    expectSilentMascot();
    // La ligne d'état remplace les points de l'attente.
    expect(screen.queryByText('…', { includeHiddenElements: true })).toBeNull();
  });

  it('plusieurs photos : « Murphy regarde tes photos… »', async () => {
    await render(reply({ photoCount: 3 }));

    expect(screen.getByText('Murphy regarde tes photos…')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy regarde tes photos')).toBe(
      screen.getByTestId('assistant-message'),
    );
  });

  it('aussi pendant « Réessayer », l’ancien texte restant dessous', async () => {
    await render(reply({ content: 'Une ancienne réponse', status: 'retrying', photoCount: 2 }));

    expect(screen.getByText('Murphy regarde tes photos…')).toBeOnTheScreen();
    expect(screen.getByText('Une ancienne réponse')).toBeOnTheScreen();
  });

  it('s’efface dès le premier texte', async () => {
    await render(reply());

    await screen.rerender(reply({ content: 'Belle assiette !' }));

    expect(screen.queryByText(/regarde/)).toBeNull();
    // L'en-tête dit ce que Murphy fait à la place : il écrit la réponse (#261).
    expect(screen.getByText('écrit…', { includeHiddenElements: true })).toBeOnTheScreen();
  });

  it('un outil au travail prend la ligne', async () => {
    await render(reply({ activity: [{ label: 'cherche « pâtes »', state: 'running' }] }));

    expect(screen.getByText('Murphy cherche « pâtes »…')).toBeOnTheScreen();
    expect(screen.queryByText(/regarde/)).toBeNull();
  });

  it.each([
    ['sans photo', { photoCount: 0 }],
    ['sans nombre de photos', { photoCount: undefined }],
  ])('%s, Murphy réfléchit comme avant', async (_case, props) => {
    await render(reply(props));

    expect(screen.queryByText(/regarde/)).toBeNull();
    expect(screen.getByLabelText('Murphy réfléchit')).toBeOnTheScreen();
  });

  it.each(['complete', 'interrupted', 'error'] as const)(
    'une réponse %s ne regarde plus rien',
    async (status) => {
      await render(reply({ status, photoCount: 2 }));

      expect(screen.queryByText(/regarde/)).toBeNull();
    },
  );

  describe('annonce', () => {
    it('dite une fois, poliment, dès que la réponse attend', async () => {
      await render(reply({ photoCount: 2 }));
      expect(announce).toHaveBeenCalledWith('Murphy regarde tes photos', { queue: true });

      await screen.rerender(reply({ photoCount: 2 }));
      await screen.rerender(reply({ photoCount: 2, content: 'Je vois' }));

      expect(announce).toHaveBeenCalledTimes(1);
    });

    it('pas dite de nouveau quand la ligne revient après un outil', async () => {
      await render(reply());
      await screen.rerender(
        reply({ activity: [{ label: 'cherche « pâtes »', state: 'running' }] }),
      );
      announce.mockClear();

      await screen.rerender(reply({ activity: [{ label: 'a cherché « pâtes »', state: 'done' }] }));

      expect(screen.getByText('Murphy regarde ta photo…')).toBeOnTheScreen();
      expect(announce).not.toHaveBeenCalled();
    });

    it('dite de nouveau quand « Réessayer » repart', async () => {
      await render(reply({ content: 'Je vois', status: 'interrupted' }));
      expect(announce).not.toHaveBeenCalled();

      await screen.rerender(reply({ content: 'Je vois', status: 'retrying' }));

      expect(announce).toHaveBeenCalledTimes(1);
      expect(announce).toHaveBeenCalledWith('Murphy regarde ta photo', { queue: true });
    });

    it('dite aussi sans clé de message, hors de la liste', async () => {
      await render(reply({ messageKey: undefined }));

      expect(announce).toHaveBeenCalledTimes(1);
    });

    it('dite aussi quand la nouvelle réponse arrive dans une cellule recyclée', async () => {
      await render(reply({ messageKey: 'r1', content: 'Fini', status: 'complete' }));

      await screen.rerender(reply({ messageKey: 'r2' }));

      expect(announce).toHaveBeenCalledTimes(1);
      expect(announce).toHaveBeenCalledWith('Murphy regarde ta photo', { queue: true });
    });
  });
});

describe('ligne d’état « Murphy lit ton document… »', () => {
  const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');

  beforeEach(() => {
    announce.mockReset();
    announce.mockImplementation(() => undefined);
  });

  afterAll(() => {
    announce.mockRestore();
  });

  type Props = Parameters<typeof AssistantMessage>[0];

  function reply(props: Partial<Props> = {}) {
    return (
      <AssistantMessage
        messageKey="r1"
        content=""
        status="streaming"
        documentCount={1}
        onCopy={jest.fn()}
        {...props}
      />
    );
  }

  it('un document : « Murphy lit ton document… », Murphy réfléchit, dit une fois', async () => {
    await render(reply());

    expect(screen.getByText('Murphy lit ton document…')).toBeOnTheScreen();
    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy lit ton document')).toBe(
      screen.getByTestId('assistant-message'),
    );
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith('Murphy lit ton document', { queue: true });
  });

  it('deux documents : « Murphy lit tes documents… »', async () => {
    await render(reply({ documentCount: 2 }));

    expect(screen.getByText('Murphy lit tes documents…')).toBeOnTheScreen();
  });

  it('une photo et un document : la ligne parle du document', async () => {
    await render(reply({ photoCount: 1, documentCount: 1 }));

    expect(screen.getByText('Murphy lit ton document…')).toBeOnTheScreen();
    expect(screen.queryByText(/regarde/)).toBeNull();
  });

  it('deux photos et un document : toujours le document', async () => {
    await render(reply({ photoCount: 2, documentCount: 1 }));

    expect(screen.getByText('Murphy lit ton document…')).toBeOnTheScreen();
  });

  it('s’efface dès le premier texte', async () => {
    await render(reply());

    await screen.rerender(reply({ content: 'Voici le résumé' }));

    expect(screen.queryByText(/lit ton document/)).toBeNull();
  });

  it('une réponse finie ne lit plus rien', async () => {
    await render(reply({ status: 'complete', content: 'Fini' }));

    expect(screen.queryByText(/lit ton document/)).toBeNull();
  });
});

describe('cartes du carnet de recettes (#587)', () => {
  it('montre les recettes trouvées sous la réponse, à la place de leur bulle', async () => {
    await render(
      <AssistantMessage
        content="Dans ton carnet :"
        status="complete"
        onCopy={jest.fn()}
        stepsExpanded
        activity={[
          { tool: 'web_search', label: 'a cherché « poêlée » sur internet', state: 'done' },
          {
            tool: 'recipes',
            label: 'a cherché « courgette » dans ton carnet',
            state: 'done',
            recipe: { action: 'found', recipes: [recipeSummary(1)] },
          },
        ]}
      />,
    );

    expect(screen.getByTestId('recipe-found-1')).toHaveTextContent(
      /Curry de poulet au lait de coco/,
    );
    expect(screen.getByText('1 étape')).toBeOnTheScreen();
    const labels = screen
      .getAllByTestId('step-label')
      .map((row) => row.props['children'] as string);
    expect(labels).toEqual(['A cherché « poêlée » sur internet']);
  });

  it('une recherche qui ne trouve rien reste une bulle', async () => {
    await render(
      <AssistantMessage
        content="Rien dans ton carnet."
        status="complete"
        onCopy={jest.fn()}
        activity={[
          {
            tool: 'recipes',
            label: 'a cherché « tarte » dans ton carnet',
            state: 'done',
            recipe: { action: 'found', recipes: [] },
          },
        ]}
      />,
    );

    expect(screen.getByText('1 étape')).toBeOnTheScreen();
    expect(screen.queryByTestId('recipe-cards')).toBeNull();
  });
});

describe('cartes de la semaine des repas (#602)', () => {
  it('une case changée et « Faire les courses » prennent la place de leurs bulles', async () => {
    await render(
      <AssistantMessage
        content="C’est fait."
        status="complete"
        onCopy={jest.fn()}
        stepsExpanded
        activity={[
          { tool: 'meals', label: 'a lu la semaine', state: 'done' },
          {
            tool: 'meals',
            label: 'a mis « Resto » mardi soir',
            state: 'done',
            meal: {
              action: 'changed',
              date: '2027-01-05',
              meal: 'dinner',
              before: null,
              after: { kind: 'text', title: 'Resto' },
            },
          },
          {
            tool: 'meals',
            label: 'a compté les courses',
            state: 'done',
            meal: {
              action: 'shopping',
              start: '2027-01-04',
              from: '2027-01-04',
              meals: 5,
              needs: 9,
            },
          },
        ]}
      />,
    );

    expect(screen.getByTestId('meal-change-1')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Faire les courses' })).toBeOnTheScreen();
    expect(screen.getByText('1 étape')).toBeOnTheScreen();
    const labels = screen
      .getAllByTestId('step-label')
      .map((row) => row.props['children'] as string);
    expect(labels).toEqual(['A lu la semaine']);
  });

  it('des courses sans rien à acheter restent une bulle, sans bouton', async () => {
    await render(
      <AssistantMessage
        content="Rien à acheter."
        status="complete"
        onCopy={jest.fn()}
        activity={[
          {
            tool: 'meals',
            label: 'a compté les courses',
            state: 'done',
            meal: {
              action: 'shopping',
              start: '2027-01-04',
              from: '2027-01-04',
              meals: 0,
              needs: 0,
            },
          },
        ]}
      />,
    );

    expect(screen.getByText('1 étape')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Faire les courses' })).toBeNull();
  });
});
