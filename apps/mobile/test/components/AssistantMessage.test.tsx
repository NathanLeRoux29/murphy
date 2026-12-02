import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { Alert, Linking, StyleSheet, type TextStyle } from 'react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { colors, fontFamily, MIN_TOUCH } from '../../src/theme';
import { source } from '../fakeServer';

const openURL = jest.spyOn(Linking, 'openURL');

beforeEach(() => {
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
});

function renderedTree(): string {
  return JSON.stringify(screen.toJSON());
}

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
