import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { Linking, StyleSheet, type TextStyle } from 'react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import type { ActivityItem, ToolActivity } from '../../src/state/messages';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii } from '../../src/theme';

const openURL = jest.spyOn(Linking, 'openURL');

beforeEach(() => {
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
});

function renderedTree(): string {
  return JSON.stringify(screen.toJSON());
}

type Mood = 'content' | 'reflechit' | 'oups' | 'travaille';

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
    /^Murphy (est content|réfléchit|a eu un souci|fait dodo|travaille)$/,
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
    expect(openURL).toHaveBeenCalledWith('https://example.com');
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

function tool(key: string, label: string, state: ToolActivity['state']): ToolActivity {
  return { kind: 'tool', key, label, state };
}

const WEATHER_RUNNING = tool('a', 'regarde la météo à Villebidon', 'running');
const WEATHER_DONE = tool('a', 'a regardé la météo à Villebidon', 'done');
const WEATHER_CANCELLED = tool('a', 'regarde la météo à Villebidon', 'cancelled');

async function renderWithActivity(
  content: string,
  status: Parameters<typeof AssistantMessage>[0]['status'],
  activity: readonly ActivityItem[],
) {
  await render(
    <AssistantMessage content={content} status={status} activity={activity} onCopy={jest.fn()} />,
  );
}

describe('bulles des outils dans une réponse', () => {
  it('pendant l’outil, dit ce que fait Murphy, dans la réponse, et Murphy travaille', async () => {
    await renderWithActivity('', 'streaming', [WEATHER_RUNNING]);

    const cell = screen.getByTestId('assistant-message');
    const bubble = within(cell).getByTestId('tool-bubble');
    expect(within(bubble).getByText('Murphy regarde la météo à Villebidon…')).toBeOnTheScreen();
    expect(bubble.props).toMatchObject({
      accessibilityLabel: 'Murphy regarde la météo à Villebidon, en cours',
    });
    // Un indicateur discret, violet, montre que l'outil tourne, pour l'œil seulement : le lecteur
    // d'écran ne le trouve pas.
    const spinner = within(bubble).getByTestId('tool-running', { includeHiddenElements: true });
    expect(spinner.props).toMatchObject({ color: colors.accent });
    expect(screen.queryByTestId('tool-running')).toBeNull();
    // Le texte d'un outil en cours est plus clair que celui d'un outil terminé.
    expect(textStyle('Murphy regarde la météo à Villebidon…')).toMatchObject({
      color: colors.text,
      fontSize: fontSize.caption,
    });
    expect(mascot('travaille')).toBeOnTheScreen();
    expect(queryMascot('reflechit')).toBeNull();
    expectSilentMascot();
    // La bulle dit déjà l'attente : ni « Murphy réfléchit » sur la cellule, ni points.
    expect(cell.props['accessibilityLabel']).toBeUndefined();
    expect(screen.queryByText('…', { includeHiddenElements: true })).toBeNull();
  });

  it('au résultat, la bulle prend le libellé au passé, sans indicateur', async () => {
    await renderWithActivity('', 'streaming', [WEATHER_DONE]);

    const bubble = screen.getByTestId('tool-bubble');
    expect(within(bubble).getByText('Murphy a regardé la météo à Villebidon')).toBeOnTheScreen();
    expect(bubble.props).toMatchObject({
      accessibilityLabel: 'Murphy a regardé la météo à Villebidon',
    });
    expect(screen.queryByTestId('tool-running', { includeHiddenElements: true })).toBeNull();
    // Plus aucun outil ne tourne : Murphy réfléchit de nouveau, en attendant son texte.
    expect(mascot('reflechit')).toBeOnTheScreen();
    expect(screen.getByLabelText('Murphy réfléchit')).toBe(screen.getByTestId('assistant-message'));
  });

  it('une bulle annulée le dit, discrètement', async () => {
    await renderWithActivity('Il fait', 'interrupted', [WEATHER_CANCELLED]);

    const bubble = screen.getByTestId('tool-bubble');
    expect(within(bubble).getByText('Murphy regarde la météo à Villebidon')).toBeOnTheScreen();
    expect(within(bubble).getByText('annulé')).toBeOnTheScreen();
    expect(textStyle('annulé')).toMatchObject({
      color: colors.textSecondary,
      fontFamily: fontFamily.semiBold,
      fontSize: fontSize.caption,
    });
    expect(bubble.props).toMatchObject({
      accessibilityLabel: 'Murphy regarde la météo à Villebidon, annulé',
    });
    expect(screen.queryByText(/…$/)).toBeNull();
    expect(mascot('content')).toBeOnTheScreen();
  });

  it('montre chaque bulle dans l’ordre, avant le texte de la réponse', async () => {
    await renderWithActivity('Il fait beau.', 'complete', [
      tool('a', 'a regardé la date et l’heure', 'done'),
      tool('b', 'a regardé la météo à Villebidon', 'done'),
    ]);

    const texts = screen
      .getAllByTestId('tool-bubble')
      .map((bubble) => bubble.props['accessibilityLabel'] as string);
    expect(texts).toEqual([
      'Murphy a regardé la date et l’heure',
      'Murphy a regardé la météo à Villebidon',
    ]);
    const tree = renderedTree();
    expect(tree.indexOf('Murphy a regardé la météo à Villebidon')).toBeLessThan(
      tree.indexOf('Il fait beau.'),
    );
    expect(mascot('content')).toBeOnTheScreen();
  });

  it('pendant un outil, Murphy travaille même après du texte, sauf en erreur', async () => {
    await renderWithActivity('Je regarde.', 'streaming', [WEATHER_RUNNING]);
    expect(mascot('travaille')).toBeOnTheScreen();

    // Même avec un outil encore en cours, une réponse en erreur montre « oups ».
    await screen.rerender(
      <AssistantMessage
        content="Je regarde."
        status="error"
        activity={[WEATHER_RUNNING]}
        onCopy={jest.fn()}
      />,
    );
    expect(mascot('oups')).toBeOnTheScreen();
    expect(queryMascot('travaille')).toBeNull();
  });

  it('pendant une reprise, un outil en cours fait travailler Murphy, sans « réfléchit »', async () => {
    await renderWithActivity('Ancien texte', 'retrying', [WEATHER_RUNNING]);

    expect(mascot('travaille')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
    expect(screen.queryByText('…', { includeHiddenElements: true })).toBeNull();
  });

  it('n’affiche pas les actions proposées : c’est la carte de confirmation', async () => {
    await renderWithActivity('', 'streaming', [
      {
        kind: 'action',
        key: 'b',
        title: 'Ajouter un rendez-vous',
        detail: 'Mardi à 10 h',
        decision: 'pending',
      },
    ]);

    expect(screen.queryByTestId('tool-bubble')).toBeNull();
    expect(screen.queryByText('Ajouter un rendez-vous')).toBeNull();
    expect(mascot('reflechit')).toBeOnTheScreen();
  });

  it('reconstruit la vue native quand l’attente devient un outil, sans garder « Murphy réfléchit »', async () => {
    await render(<AssistantMessage key="a" content="" status="streaming" onCopy={jest.fn()} />);
    const cell = screen.getByTestId('assistant-message');

    await screen.rerender(
      <AssistantMessage
        key="a"
        content=""
        status="streaming"
        activity={[WEATHER_RUNNING]}
        onCopy={jest.fn()}
      />,
    );

    expect(screen.getByTestId('assistant-message')).not.toBe(cell);
  });

  it('un libellé déjà coupé par « … » n’en reçoit pas un second pendant l’outil', async () => {
    await renderWithActivity('', 'streaming', [
      tool('a', 'regarde la météo à Villebidon-sur-Mer…', 'running'),
    ]);

    expect(screen.getByText('Murphy regarde la météo à Villebidon-sur-Mer…')).toBeOnTheScreen();
    expect(screen.queryByText(/……$/)).toBeNull();
  });

  it('dessine la bulle avec les jetons du thème, en petit', async () => {
    await renderWithActivity('', 'streaming', [WEATHER_DONE]);

    expect(screen.getByTestId('tool-bubble')).toHaveStyle({
      borderRadius: radii.bubble,
      borderColor: colors.borderStrong,
      backgroundColor: colors.surface,
      alignSelf: 'flex-start',
    });
    expect(textStyle('Murphy a regardé la météo à Villebidon')).toMatchObject({
      color: colors.textSecondary,
      fontFamily: fontFamily.regular,
      fontSize: fontSize.caption,
    });
  });
});
