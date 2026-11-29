import { fireEvent, render, screen } from '@testing-library/react-native';
import { Linking, StyleSheet, type TextStyle } from 'react-native';

import { AssistantMessage } from '../../src/components/AssistantMessage';
import { colors, fontFamily } from '../../src/theme';

const openURL = jest.spyOn(Linking, 'openURL');

beforeEach(() => {
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
});

function renderedTree(): string {
  return JSON.stringify(screen.toJSON());
}

/** The rendered tree without the mascot, which is drawn in SVG. */
function treeWithoutMascot(): string {
  const mascot = JSON.stringify(screen.getByLabelText(/^Murphy /).toJSON());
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
    expect(screen.getByLabelText('Murphy est content')).toBeOnTheScreen();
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

    expect(screen.getByLabelText('Murphy réfléchit')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Murphy est content')).toBeNull();
    // Les points de suspension ne doublent pas l'annonce de la mascotte au lecteur d'écran.
    expect(screen.getByText('…', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.queryByText('…')).toBeNull();
  });

  it('montre le texte reçu pendant la réponse, avec la mascotte contente', async () => {
    await renderReply('Bien', 'streaming');

    expect(screen.getByText('Bien')).toBeOnTheScreen();
    expect(screen.queryByText('…', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByLabelText('Murphy est content')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
  });

  it('passe de « réfléchit » à « content » dès le premier texte', async () => {
    await render(<AssistantMessage content="" status="streaming" onCopy={jest.fn()} />);
    expect(screen.getByLabelText('Murphy réfléchit')).toBeOnTheScreen();

    await screen.rerender(<AssistantMessage content="Bon" status="streaming" onCopy={jest.fn()} />);

    expect(screen.getByLabelText('Murphy est content')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Murphy réfléchit')).toBeNull();
  });

  it.each(['complete', 'error', 'interrupted'] as const)(
    'ne réfléchit plus une fois la réponse %s, même vide',
    async (status) => {
      await renderReply('', status);

      expect(screen.getByLabelText('Murphy est content')).toBeOnTheScreen();
    },
  );

  it('dessine la mascotte en petit, à la taille d’une ligne de nom', async () => {
    await renderReply('Bonjour');

    expect(screen.getByLabelText('Murphy est content')).toHaveStyle({ width: 24, height: 24 });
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
