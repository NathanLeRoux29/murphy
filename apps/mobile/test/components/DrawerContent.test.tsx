import type { Conversation } from '@murphy/shared';
import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { DrawerContent, type DrawerContentProps } from '../../src/components/DrawerContent';
import { groupByDate } from '../../src/format/groupByDate';
import { colors, fontFamily, MIN_TOUCH } from '../../src/theme';

// The real grouping, counted: a render that changes neither the list nor `now` does not redo it.
jest.mock('../../src/format/groupByDate', () => {
  const actual = jest.requireActual<typeof import('../../src/format/groupByDate')>(
    '../../src/format/groupByDate',
  );
  return { ...actual, groupByDate: jest.fn(actual.groupByDate) };
});

const INSETS = { top: 24, bottom: 16, left: 0, right: 0 };

// Local times, in the time zone of the machine that runs the tests: the groups are counted in the
// phone's time zone, so each date stays in its group whatever that zone is.
const NOW = new Date(2026, 10, 29, 12, 0);

function conversation(id: string, title: string | null, updated: Date): Conversation {
  return { id, title, createdAt: updated.toISOString(), updatedAt: updated.toISOString() };
}

const TODAY = conversation(
  '11111111-1111-4111-8111-111111111111',
  'Crêpes',
  new Date(2026, 10, 29, 11, 0),
);
const TODAY_UNTITLED = conversation(
  '22222222-2222-4222-8222-222222222222',
  null,
  new Date(2026, 10, 29, 10, 0),
);
const YESTERDAY = conversation(
  '33333333-3333-4333-8333-333333333333',
  'Vacances',
  new Date(2026, 10, 28, 12, 0),
);
const OLDER = conversation(
  '44444444-4444-4444-8444-444444444444',
  'Jardin',
  new Date(2026, 10, 20, 12, 0),
);
const ALL = [TODAY, TODAY_UNTITLED, YESTERDAY, OLDER];

async function renderContent(props: Partial<DrawerContentProps> = {}) {
  const handlers = {
    onNewConversation: jest.fn(),
    onSelect: jest.fn(),
    onLongPress: jest.fn(),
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

  it('ne regroupe à nouveau que si la liste ou le moment change', async () => {
    const grouped = jest.mocked(groupByDate);
    const { view, ...handlers } = await renderContent();
    const rerender = (props: Partial<DrawerContentProps>) =>
      view.rerender(
        <SafeAreaProvider
          initialMetrics={{ frame: { x: 0, y: 0, width: 320, height: 640 }, insets: INSETS }}
        >
          <DrawerContent conversations={ALL} activeId={null} now={NOW} {...handlers} {...props} />
        </SafeAreaProvider>,
      );
    grouped.mockClear();

    await rerender({ activeId: TODAY.id });
    expect(grouped).not.toHaveBeenCalled();

    await rerender({ activeId: TODAY.id, now: new Date(2026, 10, 30, 12, 0) });
    expect(grouped).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('header', { name: 'Hier' })).toBeOnTheScreen();
  });

  it('n’affiche aucun groupe sans conversation', async () => {
    await renderContent({ conversations: [] });

    expect(headings()).toEqual(['Murphy']);
    expect(screen.queryByText("Aujourd'hui")).toBeNull();
  });

  it('un appui sur une conversation la choisit', async () => {
    const { onSelect } = await renderContent();

    await fireEvent.press(conversationButton('yesterday', 'Vacances'));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(YESTERDAY.id);
  });

  it('un appui long sur une conversation demande ses actions, sans l’ouvrir', async () => {
    const { onSelect, onLongPress } = await renderContent();

    await fireEvent(conversationButton('older', 'Jardin'), 'longPress');

    expect(onLongPress).toHaveBeenCalledTimes(1);
    expect(onLongPress).toHaveBeenCalledWith(OLDER.id);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('dit aux lecteurs d’écran que l’appui long renomme ou supprime', async () => {
    await renderContent();

    for (const [group, title] of [
      ['today', 'Crêpes'],
      ['today', 'Nouvelle discussion'],
      ['yesterday', 'Vacances'],
    ] as const) {
      expect(conversationButton(group, title)).toHaveProp(
        'accessibilityHint',
        'Appui long pour renommer ou supprimer',
      );
    }
  });

  it('propose « Renommer » et « Supprimer » comme actions des lecteurs d’écran', async () => {
    const { onSelect, onLongPress } = await renderContent();
    const row = conversationButton('yesterday', 'Vacances');

    expect(row).toHaveProp('accessibilityActions', [
      { name: 'rename', label: 'Renommer' },
      { name: 'delete', label: 'Supprimer' },
    ]);
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'rename' } });
    expect(onLongPress).toHaveBeenLastCalledWith(YESTERDAY.id, 'rename');
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'delete' } });
    expect(onLongPress).toHaveBeenLastCalledWith(YESTERDAY.id, 'delete');
    // Une action inconnue (« activate », « longpress »…) ne fait rien de plus.
    await fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'magicTap' } });
    expect(onLongPress).toHaveBeenCalledTimes(2);
    expect(onSelect).not.toHaveBeenCalled();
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
