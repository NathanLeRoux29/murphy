import { router } from 'expo-router';
import { Drawer, useDrawerStatus, type DrawerContentComponentProps } from 'expo-router/drawer';
import { useEffect, useRef, useState } from 'react';

import { ConversationActions, type ConversationAction } from '../../components/ConversationActions';
import { DrawerContent } from '../../components/DrawerContent';
import { useConversationStore } from '../../state/conversations';
import { useMessageStore } from '../../state/messages';
import { refresh } from '../../state/refresh';
import { colors, headerScreenOptions, radii } from '../../theme';

/** The conversation on screen, from the menu's navigation state; `null` on another screen. */
function openConversationId({
  routes,
  index,
}: DrawerContentComponentProps['state']): string | null {
  const route = routes[index];
  if (route?.name !== 'c/[id]') return null;
  return (route.params as { id: string }).id;
}

/**
 * The menu, linked to the app: the conversation list, and the navigation. Each time it opens, the
 * list and the open conversation are read again, and the date groups counted from that moment.
 */
function Menu({ state, navigation }: DrawerContentComponentProps) {
  const conversations = useConversationStore((store) => store.conversations);
  const open = useDrawerStatus() === 'open';
  const [now, setNow] = useState(() => new Date());
  // The groups are counted from the moment the menu opens: at once, while the list is read again.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setNow(new Date());
  }
  // One creation at a time: a second press while the first one is under way does nothing.
  const creating = useRef(false);
  const activeId = openConversationId(state);
  // The conversation on screen as of the last render: read when a deletion ends, the screen may
  // have changed since the press.
  const activeIdNow = useRef(activeId);
  useEffect(() => {
    activeIdNow.current = activeId;
  });
  // The conversation pressed long, and the action a screen reader asked for: its panel. It closes
  // by itself if the conversation leaves the list (deleted, here or elsewhere).
  const [actions, setActions] = useState<{ id: string; action: ConversationAction | null } | null>(
    null,
  );
  const actionsFor = conversations.find((c) => c.id === actions?.id) ?? null;

  useEffect(() => {
    if (!open) return;
    // Counted again once the list is read.
    void refresh().finally(() => {
      setNow(new Date());
    });
  }, [open]);

  /**
   * Opens the conversation `id`; already on screen, it stays as it is. Navigating closes the menu
   * (the menu's router does it).
   */
  function openConversation(id: string) {
    router.navigate({ pathname: '/c/[id]', params: { id } });
  }

  // Provisional, until the « Nouvelle discussion » screen (task 10): the conversation is created
  // here, then opened. A failure is answered by the conversation store, like any other call
  // (Réglages for a refused code, the server marked unreachable); the menu stays open.
  async function createConversation() {
    if (creating.current) return;
    creating.current = true;
    const created = await useConversationStore.getState().create();
    creating.current = false;
    if (created.ok) openConversation(created.value.id);
  }

  const content = (
    <DrawerContent
      conversations={conversations}
      activeId={activeId}
      now={now}
      onNewConversation={() => {
        void createConversation();
      }}
      onSelect={openConversation}
      onLongPress={(id, action) => {
        setActions({ id, action: action ?? null });
      }}
      onSettings={() => {
        navigation.closeDrawer();
        router.push('/settings');
      }}
    />
  );

  return (
    <>
      {content}
      <ConversationActions
        conversation={actionsFor}
        initialStep={actions?.action ?? null}
        rename={(id, title) => useConversationStore.getState().rename(id, title)}
        remove={(id) => useConversationStore.getState().remove(id)}
        onClose={() => {
          setActions(null);
        }}
        onDeleted={(id) => {
          // The conversation on screen is gone: its reply stops, and the app goes back to the
          // opening screen (« Nouvelle discussion »), in its place in the history.
          if (id !== activeIdNow.current) return;
          useMessageStore.getState().reset();
          router.replace('/');
        }}
      />
    </>
  );
}

/**
 * The side menu, over the opening screen and the conversations. The Android back button first
 * closes the open menu, then goes back to the screen visited before (history). There is a single
 * chat screen: changing conversation changes its parameters, so back does not return to the
 * previous conversation. The screens draw their own header.
 */
export default function DrawerLayout() {
  return (
    <Drawer
      backBehavior="history"
      drawerContent={(props) => <Menu {...props} />}
      screenOptions={{
        ...headerScreenOptions,
        headerShown: false,
        // Wide enough to start from the edge with Android's gesture navigation, whose back gesture
        // also starts there.
        swipeEdgeWidth: 64,
        overlayAccessibilityLabel: 'Fermer le menu',
        // The navigation theme paints its cards black: the panel takes the surface colour.
        drawerStyle: {
          backgroundColor: colors.surface,
          borderTopRightRadius: radii.drawer,
          borderBottomRightRadius: radii.drawer,
          overflow: 'hidden',
        },
      }}
    >
      <Drawer.Screen name="index" />
      <Drawer.Screen name="c/[id]" />
    </Drawer>
  );
}
