import type { Conversation } from '@murphy/shared';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { DrawerContent, type DrawerContentProps } from '../../src/components/DrawerContent';
import { colors, fontFamily, MIN_TOUCH } from '../../src/theme';

const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };

// Midday in UTC: each date below falls on the same calendar day in any time zone from -11 h to +11 h.
const NOW = new Date('2026-11-29T12:00:00Z');

function conversation(id: string, title: string | null, updatedAt: string): Conversation {
  return { id, title, createdAt: updatedAt, updatedAt };
}

const TODAY = conversation(
  '11111111-1111-4111-8111-111111111111',
  'Crêpes',
  '2026-11-29T11:00:00Z',
);
const TODAY_UNTITLED = conversation(
  '22222222-2222-4222-8222-222222222222',
  null,
  '2026-11-29T10:00:00Z',
);
const YESTERDAY = conversation(
  '33333333-3333-4333-8333-333333333333',
  'Vacances',
  '2026-11-28T12:00:00Z',
);
const OLDER = conversation(
  '44444444-4444-4444-8444-444444444444',
  'Jardin',
  '2026-11-20T12:00:00Z',
);
const ALL = [TODAY, TODAY_UNTITLED, YESTERDAY, OLDER];

async function renderContent(props: Partial<DrawerContentProps> = {}) {
  const handlers = {
    onNewConversation: jest.fn(),
    onSelect: jest.fn(),
    onSettings: jest.fn(),
  };
  const view = await render(
    <SafeAreaProvider
      initialMetrics={{ frame: { x: 0, y: 0, width: 320, height: 640 }, insets: INSETS }}
    >
      <DrawerContent conversations={ALL} activeId={null} now={NOW} {...handlers} {...props} />
    </SafeAreaProvider>,
  );
  return { ...handlers, view };
}

/** The button of a conversation in the list, found by its title in its date group. */
function conversationButton(group: string, title: string) {
  return within(screen.getByTestId(`drawer-group-${group}`)).getByRole('button', { name: title });
}

function flatStyle(element: { props: { style?: unknown } }): ViewStyle {
  return StyleSheet.flatten(element.props.style as ViewStyle | undefined) ?? {};
}

/** The text of each heading, in order. */
function headings(): unknown[] {
  return screen.getAllByRole('header').map((heading) => heading.props['children'] as unknown);
}

describe('contenu du menu de côté', () => {
  it('montre l’en-tête « Murphy » avec la mascotte contente', async () => {
    await renderContent();

    expect(screen.getByRole('header', { name: 'Murphy' })).toBeOnTheScreen();
    // Beside « Murphy », the mascot is a decoration: screen readers skip it.
    expect(screen.getByTestId('murphy-content', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.queryByTestId('murphy-content')).toBeNull();
  });

  it('groupe les conversations en « Aujourd’hui », « Hier » et « Plus ancien », dans l’ordre', async () => {
    await renderContent();

    expect(headings()).toEqual(['Murphy', "Aujourd'hui", 'Hier', 'Plus ancien']);
    expect(
      within(screen.getByTestId('drawer-group-today'))
        .getAllByRole('button')
        .map((button) => button.props['accessibilityLabel'] as unknown),
    ).toEqual(['Crêpes', 'Nouvelle discussion']);
    expect(conversationButton('yesterday', 'Vacances')).toBeOnTheScreen();
    expect(conversationButton('older', 'Jardin')).toBeOnTheScreen();
  });

  it('n’affiche aucun groupe sans conversation', async () => {
    await renderContent({ conversations: [] });

    expect(headings()).toEqual(['Murphy']);
    expect(screen.queryByText('Aujourd’hui')).toBeNull();
  });

  it('un appui sur une conversation la choisit', async () => {
    const { onSelect } = await renderContent();

    await fireEvent.press(conversationButton('yesterday', 'Vacances'));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(YESTERDAY.id);
  });

  it('« Nouvelle discussion » en haut du menu en demande une', async () => {
    const { onNewConversation, onSelect } = await renderContent();

    await fireEvent.press(screen.getByTestId('drawer-new-conversation'));

    expect(onNewConversation).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('« Réglages » en bas du menu les ouvre', async () => {
    const { onSettings } = await renderContent();

    await fireEvent.press(screen.getByRole('button', { name: 'Réglages' }));

    expect(onSettings).toHaveBeenCalledTimes(1);
  });

  it('met en évidence la conversation ouverte, et elle seule', async () => {
    await renderContent({ activeId: YESTERDAY.id });

    const active = conversationButton('yesterday', 'Vacances');
    expect(active).toBeSelected();
    expect(flatStyle(active).backgroundColor).toBe(colors.userBubble);
    for (const [group, title] of [
      ['today', 'Crêpes'],
      ['older', 'Jardin'],
    ] as const) {
      const other = conversationButton(group, title);
      expect(other).not.toBeSelected();
      expect(flatStyle(other).backgroundColor).toBeUndefined();
    }
  });

  it('ne met rien en évidence hors d’une conversation', async () => {
    await renderContent({ activeId: null });

    for (const button of screen.getAllByRole('button')) expect(button).not.toBeSelected();
  });

  it('peint le menu aux couleurs du thème, sans dépendre du thème de navigation', async () => {
    await renderContent({ activeId: TODAY.id });

    expect(screen.getByTestId('drawer-content')).toHaveStyle({ backgroundColor: colors.surface });
    expect(screen.getByRole('header', { name: 'Murphy' })).toHaveStyle({
      color: colors.textStrong,
      fontFamily: fontFamily.extraBold,
    });
    expect(screen.getByRole('header', { name: 'Hier' })).toHaveStyle({
      color: colors.textSecondary,
      fontFamily: fontFamily.semiBold,
    });
    expect(within(conversationButton('older', 'Jardin')).getByText('Jardin')).toHaveStyle({
      color: colors.text,
      fontFamily: fontFamily.medium,
    });
    expect(within(conversationButton('today', 'Crêpes')).getByText('Crêpes')).toHaveStyle({
      color: colors.textStrong,
    });
  });

  it('écrit chaque titre sur une seule ligne', async () => {
    await renderContent();

    expect(within(conversationButton('older', 'Jardin')).getByText('Jardin')).toHaveProp(
      'numberOfLines',
      1,
    );
  });

  it('donne à chaque bouton une zone tactile d’au moins 44 px', async () => {
    await renderContent();

    for (const button of screen.getAllByRole('button')) {
      expect(flatStyle(button).minHeight).toBeGreaterThanOrEqual(MIN_TOUCH);
    }
  });

  it('laisse la place de la barre d’état en haut et de la barre de gestes en bas', async () => {
    await renderContent();

    expect(screen.getByTestId('drawer-content')).toHaveStyle({
      paddingTop: INSETS.top,
      paddingBottom: INSETS.bottom,
    });
  });
});
