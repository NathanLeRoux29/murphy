import type { Source } from '@murphy/shared';
import { fireEvent, render, screen, userEvent, within } from '@testing-library/react-native';
import {
  Alert,
  Linking,
  StyleSheet,
  type Insets,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { colors, fontFamily, fontSize, MIN_TOUCH } from '../../src/theme';
import { source } from '../fakeServer';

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

type Mood = 'content' | 'reflechit' | 'oups';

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
    /^Murphy (est content|réfléchit|a eu un souci|fait dodo)$/,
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

  it('montre que Murphy réfléchit tant que rien n’est arrivé', async () => {
    await renderReply('', 'streaming');

    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(queryMascot('content')).toBeNull();
    // La cellule annonce l'attente, sans arrêt séparé pour la mascotte.
    expect(screen.getByLabelText('Murphy réfléchit')).toBe(screen.getByTestId('assistant-message'));
    expectSilentMascot();
    // Les points de suspension ne doublent pas cette annonce au lecteur d'écran.
    const dots = screen.getByText('…', { includeHiddenElements: true });
    expect(dots.props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(screen.queryByText('…')).toBeNull();
  });

  it('montre le texte reçu pendant la réponse, avec la mascotte contente', async () => {
    await renderReply('Bien', 'streaming');

    expect(screen.getByText('Bien')).toBeOnTheScreen();
    expect(screen.queryByText('…', { includeHiddenElements: true })).toBeNull();
    expect(mascot('content')).toBeOnTheScreen();
    expect(queryMascot('reflechit')).toBeNull();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
  });

  it('passe de « réfléchit » à « content » dès le premier texte', async () => {
    await render(<AssistantMessage content="" status="streaming" onCopy={jest.fn()} />);
    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy réfléchit')).toBeOnTheScreen();

    await screen.rerender(<AssistantMessage content="Bon" status="streaming" onCopy={jest.fn()} />);

    expect(mascot('content')).toBeOnTheScreen();
    expect(queryMascot('reflechit')).toBeNull();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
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
    // Les points disent l'attente à l'œil seulement ; la mention de l'ancienne réponse s'efface.
    const dots = screen.getByText('…', { includeHiddenElements: true });
    expect(dots.props).toMatchObject({ accessibilityElementsHidden: true });
    expect(screen.queryByText('Réponse interrompue.')).toBeNull();
    expect(screen.queryByText("Murphy n'a pas pu répondre.")).toBeNull();
  });

  it('pendant la reprise d’une réponse vide, Murphy réfléchit aussi', async () => {
    await renderReply('', 'retrying');

    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(screen.getByText('…', { includeHiddenElements: true })).toBeTruthy();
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
    ['du gras', 'Du **[1](https://evil.example)** fondu.', { fontFamily: fontFamily.bold }],
    ['un titre', '# Crêpes [2](https://evil.example)', { fontSize: fontSize.title }],
  ])(
    'garde le style de %s autour d’un lien rendu en texte simple',
    async (_case, content, kept) => {
      await renderCited(content);

      const shown =
        StyleSheet.flatten(screen.getByText(/^[12]$/).props['style'] as TextStyle) ?? {};
      expect(shown).toMatchObject({ ...kept, color: colors.text });
      expect(shown.textDecorationLine).not.toBe('underline');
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
