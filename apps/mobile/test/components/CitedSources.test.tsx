import type { ReplySource, Source } from '@murphy/shared';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { useState } from 'react';
import {
  AccessibilityInfo,
  Alert,
  Animated,
  Linking,
  StyleSheet,
  Text,
  type TextStyle,
  type ViewStyle,
} from 'react-native';

import { CitedSources } from '../../src/components/CitedSources';
import { colors, fontFamily, MIN_TOUCH, sourceColors } from '../../src/theme';
import { conversationSource, source } from '../fakeServer';

const openURL = jest.spyOn(Linking, 'openURL');
const alert = jest.spyOn(Alert, 'alert');

beforeEach(() => {
  openURL.mockReset();
  openURL.mockResolvedValue(undefined);
  alert.mockReset();
});

const recettes = source(1, 'recettes.exemple.test', 'Recette fictive des crêpes');
const ville = source(2, 'villefictive.exemple.test', 'Les crêpes de Villefictive');
const blog = source(3, 'blog.exemple.test', 'Un blog de cuisine');
const forum = source(4, 'forum.exemple.test', 'Un forum');

/** The sources with their own state, as the reply holds it. */
function Harness({ sources }: { sources: readonly Source[] }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <CitedSources
      sources={sources}
      expanded={expanded}
      onToggle={() => {
        setExpanded((value) => !value);
      }}
    />
  );
}

async function renderSources(sources: readonly Source[]) {
  await render(<Harness sources={sources} />);
}

function pill() {
  return screen.getByTestId('sources-pill');
}

async function expand() {
  await fireEvent.press(pill());
}

/** The background that highlights source n, hidden from screen readers. */
function highlight(n: number) {
  return screen.getByTestId(`source-${String(n)}-highlight`, { includeHiddenElements: true });
}

function highlightStyle(n: number): ViewStyle {
  return StyleSheet.flatten(highlight(n).props['style'] as ViewStyle) ?? {};
}

describe('pastille des sources', () => {
  it('montre « 1 source » au singulier', async () => {
    await renderSources([recettes]);

    expect(within(pill()).getByText('1 source')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: '1 source' })).toBe(pill());
  });

  it('montre « 4 sources » au pluriel, et les initiales des 3 premiers sites seulement', async () => {
    await renderSources([recettes, ville, blog, forum]);

    expect(within(pill()).getByText('4 sources')).toBeOnTheScreen();
    const initials = screen.getAllByTestId('source-initial', { includeHiddenElements: true });
    expect(initials.map((initial) => initial.props['children'] as unknown)).toEqual([
      'R',
      'V',
      'B',
    ]);
  });

  it('cache les initiales aux lecteurs d’écran : la pastille dit déjà le nombre', async () => {
    await renderSources([recettes, ville]);

    expect(screen.queryByText('R')).toBeNull();
    expect(screen.getByText('R', { includeHiddenElements: true })).toBeTruthy();
  });

  it('n’affiche rien sans source', async () => {
    await renderSources([]);

    expect(screen.queryByTestId('sources-pill')).toBeNull();
    expect(screen.toJSON()).toBeNull();
  });

  it('pose à côté de la pastille, sur sa ligne, ce qu’on lui donne (le bouton des étapes)', async () => {
    await render(
      <CitedSources
        sources={[recettes]}
        expanded
        onToggle={jest.fn()}
        beside={<Text testID="beside">3 étapes</Text>}
      />,
    );

    const row = screen.getByTestId('sources-row');
    expect(within(row).getByTestId('sources-pill')).toBeOnTheScreen();
    expect(within(row).getByTestId('beside')).toBeOnTheScreen();
    expect(StyleSheet.flatten(row.props['style'] as ViewStyle)).toMatchObject({
      flexDirection: 'row',
      flexWrap: 'wrap',
    });
    // La liste des sources passe sous la ligne, pas entre la pastille et son voisin.
    expect(within(row).queryByTestId('sources-list')).toBeNull();
    expect(screen.getByTestId('sources-list')).toBeOnTheScreen();
  });

  it('sans source, montre seulement ce qu’on lui donne, sur la même ligne, sans l’étirer', async () => {
    await render(
      <CitedSources
        sources={[]}
        expanded={false}
        onToggle={jest.fn()}
        beside={<Text testID="beside">1 étape</Text>}
      />,
    );

    expect(screen.queryByTestId('sources-pill')).toBeNull();
    // Dans la ligne de la pastille : le bouton garde sa largeur au lieu de prendre toute la ligne.
    const row = screen.getByTestId('sources-row');
    expect(within(row).getByTestId('beside')).toBeOnTheScreen();
    expect(StyleSheet.flatten(row.props['style'] as ViewStyle)).toMatchObject({
      flexDirection: 'row',
    });
  });

  it('est repliée au départ, et se déplie au toucher', async () => {
    await renderSources([recettes, ville]);
    expect(screen.queryByText('Recette fictive des crêpes')).toBeNull();
    expect(pill().props['accessibilityState']).toMatchObject({ expanded: false });
    expect(pill().props['accessibilityHint']).toBe('Affiche la liste des sources');

    await expand();

    expect(screen.getByText('Recette fictive des crêpes')).toBeOnTheScreen();
    expect(screen.getByText('recettes.exemple.test')).toBeOnTheScreen();
    expect(screen.getByText('Les crêpes de Villefictive')).toBeOnTheScreen();
    expect(pill().props['accessibilityState']).toMatchObject({ expanded: true });
    expect(pill().props['accessibilityHint']).toBe('Masque la liste des sources');

    await expand();

    expect(screen.queryByText('Recette fictive des crêpes')).toBeNull();
  });

  it('numérote la liste comme le texte : numéro, site et titre', async () => {
    await renderSources([recettes, ville]);
    await expand();

    const second = screen.getByTestId('source-2');
    expect(within(second).getByText('2')).toBeOnTheScreen();
    expect(within(second).getByText('villefictive.exemple.test')).toBeOnTheScreen();
    expect(within(second).getByText('Les crêpes de Villefictive')).toBeOnTheScreen();
    expect(
      screen.getByRole('link', {
        name: 'Source 2 : villefictive.exemple.test, Les crêpes de Villefictive',
      }),
    ).toBe(second);
    expect(second.props['accessibilityHint']).toBe('Ouvre la source dans le navigateur');
  });

  it('met en évidence la source demandée, et elle seule', async () => {
    await render(
      <CitedSources sources={[recettes, ville]} expanded highlighted={2} onToggle={jest.fn()} />,
    );

    expect(screen.getByTestId('source-2').props['accessibilityState']).toMatchObject({
      selected: true,
    });
    expect(screen.getByTestId('source-1').props['accessibilityState']).not.toMatchObject({
      selected: true,
    });
    // Le fond de mise en évidence est pour l'œil seulement.
    expect(highlight(2).props).toMatchObject({
      accessibilityElementsHidden: true,
      importantForAccessibility: 'no-hide-descendants',
    });
    expect(highlightStyle(2).backgroundColor).toBe(colors.accentDim);
  });

  describe('fond de la source mise en évidence', () => {
    // Already a mock of React Native's Jest preset: restoring it would leave it without an answer.
    const reduceMotion = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled');

    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
      reduceMotion.mockResolvedValue(false);
    });

    function Sources({
      highlighted,
      expanded = true,
    }: {
      highlighted?: number;
      expanded?: boolean;
    }) {
      return (
        <CitedSources
          sources={[recettes, ville]}
          expanded={expanded}
          highlighted={highlighted}
          onToggle={jest.fn()}
        />
      );
    }

    it('apparaît puis disparaît en fondu, en 250 ms', async () => {
      await render(<Sources />);
      await screen.rerender(<Sources highlighted={2} />);
      expect(highlightStyle(2).opacity).toBe(0);

      await act(() => {
        jest.advanceTimersByTime(250);
      });
      expect(highlightStyle(2).opacity).toBe(1);
      expect(highlightStyle(1).opacity).toBe(0);

      await screen.rerender(<Sources />);
      expect(highlightStyle(2).opacity).toBe(1);
      await act(() => {
        jest.advanceTimersByTime(250);
      });
      expect(highlightStyle(2).opacity).toBe(0);
    });

    it('change d’un coup quand le système demande moins d’animations', async () => {
      reduceMotion.mockResolvedValue(true);
      await render(<Sources />);
      await act(async () => {
        await Promise.resolve();
      });

      await screen.rerender(<Sources highlighted={2} />);
      expect(highlightStyle(2).opacity).toBe(1);

      await screen.rerender(<Sources />);
      expect(highlightStyle(2).opacity).toBe(0);
    });

    it('le sait déjà quand un numéro déplie la liste', async () => {
      reduceMotion.mockResolvedValue(true);
      // La liste repliée : la pastille seule, comme avant le toucher d'un numéro.
      await render(<Sources expanded={false} />);
      await act(async () => {
        await Promise.resolve();
      });

      const timing = jest.spyOn(Animated, 'timing');

      await screen.rerender(<Sources highlighted={2} />);

      // Aucun fondu commencé en attendant le réglage : le fond est là d'un coup.
      expect(timing).not.toHaveBeenCalled();
      expect(highlightStyle(2).opacity).toBe(1);
      timing.mockRestore();
    });
  });

  it('garde des zones tactiles d’au moins 44 px', async () => {
    await renderSources([recettes]);
    await expand();

    for (const element of [pill(), screen.getByTestId('source-1')]) {
      const style = StyleSheet.flatten(element.props['style'] as ViewStyle) ?? {};
      expect(style.minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });

  it('ouvre une source dans le navigateur', async () => {
    await renderSources([recettes]);
    await expand();

    await fireEvent.press(screen.getByTestId('source-1'));

    expect(openURL).toHaveBeenCalledWith('https://recettes.exemple.test/page');
    expect(alert).not.toHaveBeenCalled();
  });

  it.each(['javascript:alert(1)', 'mailto:quelquun@exemple.fr'])(
    'n’ouvre jamais une source %s, même reçue du serveur : une source est une page web',
    async (url) => {
      await renderSources([{ ...recettes, url }]);
      await expand();

      await fireEvent.press(screen.getByTestId('source-1'));

      expect(openURL).not.toHaveBeenCalled();
      expect(alert).not.toHaveBeenCalled();
    },
  );

  it('ouvre l’adresse telle qu’elle a été vérifiée', async () => {
    await renderSources([{ ...recettes, url: 'https://exemple.fr\\@127.0.0.1/' }]);
    await expand();

    await fireEvent.press(screen.getByTestId('source-1'));

    expect(openURL).toHaveBeenCalledWith('https://exemple.fr/@127.0.0.1/');
  });

  it('prévient avant d’ouvrir une source qui n’est pas une adresse publique', async () => {
    await renderSources([{ ...recettes, url: 'http://192.168.1.1/admin' }]);
    await expand();

    await fireEvent.press(screen.getByTestId('source-1'));

    expect(openURL).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledWith(
      'Adresse locale',
      expect.stringContaining('http://192.168.1.1/admin'),
      expect.any(Array),
    );
  });

  describe('discussion citée', () => {
    const farBreton = conversationSource(1);
    const web = source(2, 'recettes.exemple.test', 'Recette fictive des crêpes');

    beforeEach(() => {
      // Le 4 décembre 2026, à midi de la machine (le fuseau des tests ne doit rien changer) :
      // la discussion du 12 novembre est de l'année, sans son année.
      jest.useFakeTimers({ now: new Date(2026, 11, 4, 12, 0, 0, 0) });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    async function renderWith(
      sources: readonly ReplySource[],
      props: Partial<Parameters<typeof CitedSources>[0]> = {},
    ) {
      await render(<CitedSources sources={sources} expanded onToggle={jest.fn()} {...props} />);
    }

    it('montre une bulle, « Tes discussions · 12 nov. » et le titre, numérotés comme le texte', async () => {
      await renderWith([farBreton, web]);

      const row = screen.getByTestId('source-1');
      expect(within(row).getByText('1')).toBeOnTheScreen();
      expect(within(row).getByText('Tes discussions · 12 nov.')).toBeOnTheScreen();
      expect(within(row).getByText('Recette du far breton')).toBeOnTheScreen();
      expect(
        within(row).getByTestId('source-1-conversation-icon', { includeHiddenElements: true }),
      ).toBeTruthy();
      // La page web garde son initiale.
      expect(
        within(screen.getByTestId('source-2')).getByText('recettes.exemple.test'),
      ).toBeTruthy();
    });

    it('montre « Discussion sans titre » pour une discussion sans titre', async () => {
      await renderWith([{ ...farBreton, title: null }]);

      expect(
        within(screen.getByTestId('source-1')).getByText('Discussion sans titre'),
      ).toBeTruthy();
    });

    it('la pastille montre la bulle à la place d’une initiale', async () => {
      await renderWith([farBreton, web], { expanded: false });

      const discs = screen.getAllByTestId('source-initial-circle', { includeHiddenElements: true });
      expect(discs).toHaveLength(2);
      expect(
        within(discs[0] ?? pill()).getByTestId('source-initial-conversation', {
          includeHiddenElements: true,
        }),
      ).toBeTruthy();
      const letters = screen.getAllByTestId('source-initial', { includeHiddenElements: true });
      expect(letters.map((letter) => letter.props['children'] as unknown)).toEqual(['R']);
    });

    it('est un lien « Source 1 : tes discussions, 12 novembre, … », qui ouvre la discussion', async () => {
      const onOpenConversation = jest.fn();
      await renderWith([farBreton], { onOpenConversation });

      const row = screen.getByRole('link', {
        name: 'Source 1 : tes discussions, 12 novembre, Recette du far breton',
      });
      expect(row).toBe(screen.getByTestId('source-1'));
      expect(row.props['accessibilityHint']).toBe('Ouvre la discussion');
      expect(row).toHaveStyle({ minHeight: MIN_TOUCH });

      await fireEvent.press(row);

      expect(onOpenConversation).toHaveBeenCalledWith(farBreton);
      expect(openURL).not.toHaveBeenCalled();
    });

    it('se met en évidence comme une page web quand son numéro est touché', async () => {
      await renderWith([farBreton, web], { highlighted: 1 });

      expect(screen.getByTestId('source-1').props['accessibilityState']).toMatchObject({
        selected: true,
      });
      expect(highlightStyle(1).backgroundColor).toBe(colors.accentDim);
    });

    it('pendant une réponse, reste visible mais ne se touche pas, et le dit au lecteur d’écran', async () => {
      const onOpenConversation = jest.fn();
      await renderWith([farBreton, web], { onOpenConversation, conversationsDisabled: true });

      const row = screen.getByTestId('source-1');
      expect(within(row).getByText('Recette du far breton')).toBeOnTheScreen();
      expect(row.props['accessibilityRole']).toBe('link');
      expect(row.props['accessibilityState']).toMatchObject({ disabled: true });

      await fireEvent.press(row);

      expect(onOpenConversation).not.toHaveBeenCalled();
      // Une page web, elle, s'ouvre toujours.
      expect(screen.getByTestId('source-2').props['accessibilityState']).not.toMatchObject({
        disabled: true,
      });
    });

    describe('supprimée depuis', () => {
      const deleted = new Set([farBreton.conversationId]);

      it('devient grise, « Discussion supprimée », et ne se touche plus', async () => {
        const onOpenConversation = jest.fn();
        await renderWith([farBreton, web], {
          onOpenConversation,
          deletedConversations: deleted,
        });

        const row = screen.getByTestId('source-1');
        expect(within(row).getByText('Discussion supprimée')).toBeOnTheScreen();
        expect(within(row).queryByText('Recette du far breton')).toBeNull();
        for (const text of ['1', 'Tes discussions · 12 nov.', 'Discussion supprimée']) {
          expect(within(row).getByText(text)).toHaveStyle({ color: colors.textSecondary });
        }
        expect(
          within(row).getByTestId('source-1-initial', { includeHiddenElements: true }),
        ).toHaveStyle({ backgroundColor: colors.borderStrong });

        await fireEvent.press(row);

        expect(onOpenConversation).not.toHaveBeenCalled();
        // Plus un lien : seule la page web en reste un.
        expect(screen.getAllByRole('link')).toEqual([screen.getByTestId('source-2')]);
      });

      it('se lit « Source 1 : tes discussions, 12 novembre, discussion supprimée », sans indice', async () => {
        await renderWith([farBreton], { deletedConversations: deleted });

        const row = screen.getByLabelText(
          'Source 1 : tes discussions, 12 novembre, discussion supprimée',
        );
        expect(row).toBe(screen.getByTestId('source-1'));
        expect(row.props['accessibilityHint']).toBeUndefined();
        expect(row.props['accessibilityState']).toMatchObject({ disabled: true });
      });
    });
  });

  it('montre le site tel que le serveur l’envoie, punycode compris', async () => {
    const imitation = { ...recettes, site: 'xn--pple-43d.com', url: 'https://xn--pple-43d.com/' };
    await renderSources([imitation]);
    expect(screen.getByText('X', { includeHiddenElements: true })).toBeTruthy();

    await expand();

    expect(
      screen.getByRole('link', { name: 'Source 1 : xn--pple-43d.com, Recette fictive des crêpes' }),
    ).toBeOnTheScreen();
  });

  describe('maquette C', () => {
    function flat(element: { props: Record<string, unknown> }): ViewStyle & TextStyle {
      return StyleSheet.flatten(element.props['style'] as ViewStyle & TextStyle) ?? {};
    }

    it('initiales de la pastille : disques de 22 px, une couleur par numéro, bordés de 2 px, qui se chevauchent', async () => {
      await renderSources([recettes, ville, blog, forum]);

      const discs = screen.getAllByTestId('source-initial-circle', { includeHiddenElements: true });
      expect(discs.map((disc) => flat(disc).backgroundColor)).toEqual(sourceColors.discs);
      for (const [index, disc] of discs.entries()) {
        expect(flat(disc)).toMatchObject({
          width: 22,
          height: 22,
          borderRadius: 11,
          borderWidth: 2,
          borderColor: colors.surface,
        });
        expect(flat(disc).marginLeft ?? 0).toBe(index === 0 ? 0 : -6);
      }
      const [letter] = screen.getAllByTestId('source-initial', { includeHiddenElements: true });
      expect(flat(letter ?? { props: {} })).toMatchObject({
        color: sourceColors.letter,
        fontFamily: fontFamily.extraBold,
      });
    });

    it('texte de la pastille en semi-gras 13 px, chevron discret retourné quand la liste est dépliée', async () => {
      await renderSources([recettes, ville]);

      expect(flat(within(pill()).getByText('2 sources'))).toMatchObject({
        fontFamily: fontFamily.semiBold,
        fontSize: 13,
      });
      const chevron = () => screen.getByTestId('sources-chevron', { includeHiddenElements: true });
      // Le chevron est une icône Lucide, dans l'enveloppe que la rotation retourne.
      const icon = () => (chevron().props['children'] as { props: { color?: string } }).props;
      expect(icon().color).toBe(colors.textSecondary);
      expect(flat(chevron()).transform).toBeUndefined();

      await expand();

      expect(flat(chevron()).transform).toEqual([{ rotate: '180deg' }]);
    });

    it('liste : un trait au-dessus, puis par ligne le numéro violet, l’initiale de la même couleur, le site et le titre', async () => {
      await renderSources([recettes, ville]);
      await expand();

      expect(flat(screen.getByTestId('sources-list'))).toMatchObject({
        borderTopWidth: 1,
        borderTopColor: colors.border,
      });
      const row = screen.getByTestId('source-2');
      expect(flat(row).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
      expect(flat(within(row).getByText('2'))).toMatchObject({
        color: colors.accent,
        fontFamily: fontFamily.bold,
        fontSize: 12,
      });
      const initial = within(row).getByTestId('source-2-initial', { includeHiddenElements: true });
      expect(flat(initial)).toMatchObject({
        width: 26,
        height: 26,
        borderRadius: 7,
        backgroundColor: sourceColors.discs[1],
      });
      expect(within(initial).getByText('V', { includeHiddenElements: true })).toBeTruthy();
      expect(flat(within(row).getByText('villefictive.exemple.test'))).toMatchObject({
        color: colors.textSecondary,
        fontSize: 12,
      });
      const title = within(row).getByText('Les crêpes de Villefictive');
      expect(flat(title)).toMatchObject({ color: colors.text, fontSize: 14 });
      expect(title.props['numberOfLines']).toBe(1);
    });

    it('met en évidence la source `highlighted` sur un fond violet sombre, elle seule', async () => {
      await render(
        <CitedSources sources={[recettes, ville]} expanded highlighted={2} onToggle={jest.fn()} />,
      );

      // Le fond est derrière la ligne, qu'il remplit : il apparaît en fondu (voir plus haut).
      expect(highlightStyle(2)).toMatchObject({
        backgroundColor: colors.accentDim,
        borderRadius: flat(screen.getByTestId('source-2')).borderRadius,
      });
      expect(flat(screen.getByTestId('source-2')).backgroundColor).toBeUndefined();
    });
  });
});
