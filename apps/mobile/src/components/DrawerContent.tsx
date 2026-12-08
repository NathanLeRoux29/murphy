import type { Conversation } from '@murphy/shared';
import { memo, useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { groupByDate } from '../format/groupByDate';
import { displayTitle } from '../state/conversations';
import { Settings, SquarePen } from './icons';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MENU_ICON_GAP,
  MIN_TOUCH,
  radii,
  spacing,
} from '../theme';
import type { ConversationAction } from './ConversationActions';
import { Icon } from './Icon';
import { Murphy } from './Murphy';

export interface DrawerContentProps {
  /** Sorted like the server: the most recently updated first. */
  conversations: readonly Conversation[];
  /** The conversation on screen, highlighted; `null` on any other screen. */
  activeId: string | null;
  /** When « Aujourd'hui » and « Hier » are counted from. */
  now: Date;
  onNewConversation: () => void;
  onSelect: (id: string) => void;
  /**
   * A long press on a conversation: its actions (rename, delete). A screen reader may also ask
   * for one of them directly (`action`).
   */
  onLongPress: (id: string, action?: ConversationAction) => void;
  onSettings: () => void;
}

interface ConversationRowProps {
  conversation: Conversation;
  active: boolean;
  onSelect: (id: string) => void;
  onLongPress: DrawerContentProps['onLongPress'];
}

/** The actions screen readers offer on a conversation, besides the long press. */
const ROW_ACTIONS: { name: ConversationAction; label: string }[] = [
  { name: 'rename', label: 'Renommer' },
  { name: 'delete', label: 'Supprimer' },
];

function isConversationAction(name: string): name is ConversationAction {
  return ROW_ACTIONS.some((action) => action.name === name);
}

const ConversationRow = memo(function ConversationRow({
  conversation,
  active,
  onSelect,
  onLongPress,
}: ConversationRowProps) {
  const title = displayTitle(conversation);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityHint="Appui long pour renommer ou supprimer"
      accessibilityState={{ selected: active }}
      accessibilityActions={ROW_ACTIONS}
      onAccessibilityAction={({ nativeEvent: { actionName } }) => {
        if (isConversationAction(actionName)) onLongPress(conversation.id, actionName);
      }}
      style={[styles.row, active && styles.activeRow]}
      onPress={() => {
        onSelect(conversation.id);
      }}
      onLongPress={() => {
        onLongPress(conversation.id);
      }}
    >
      <Text numberOfLines={1} style={[styles.rowText, active && styles.activeRowText]}>
        {title}
      </Text>
    </Pressable>
  );
});

/**
 * The side menu (spec §3.3): the Murphy header, « Nouvelle discussion », the conversations grouped
 * by date in the phone's time zone, the open one highlighted, and Réglages at the bottom. Takes its
 * colours from the theme tokens, not from the navigation theme.
 */
export function DrawerContent({
  conversations,
  activeId,
  now,
  onNewConversation,
  onSelect,
  onLongPress,
  onSettings,
}: DrawerContentProps) {
  const insets = useSafeAreaInsets();
  // Not counted again when only the highlight changes.
  const groups = useMemo(() => groupByDate(conversations, now), [conversations, now]);

  return (
    <View
      testID="drawer-content"
      style={[styles.panel, { paddingTop: insets.top, paddingBottom: insets.bottom }]}
    >
      <View style={styles.header}>
        <Murphy mood="content" size={32} accessible={false} />
        <Text accessibilityRole="header" style={styles.headerTitle}>
          Murphy
        </Text>
      </View>

      <Pressable
        testID="drawer-new-conversation"
        accessibilityRole="button"
        accessibilityLabel="Nouvelle discussion"
        style={styles.newButton}
        onPress={onNewConversation}
      >
        <View style={styles.buttonContent}>
          <Icon icon={SquarePen} size={iconSize.menu} color={colors.accent} />
          <Text style={styles.newButtonText}>Nouvelle discussion</Text>
        </View>
      </Pressable>

      <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
        {groups.map((group) => (
          <View key={group.key} testID={`drawer-group-${group.key}`} style={styles.group}>
            <Text accessibilityRole="header" style={styles.groupTitle}>
              {group.title}
            </Text>
            {group.items.map((conversation) => (
              <ConversationRow
                key={conversation.id}
                conversation={conversation}
                active={conversation.id === activeId}
                onSelect={onSelect}
                onLongPress={onLongPress}
              />
            ))}
          </View>
        ))}
      </ScrollView>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Réglages"
        style={styles.settings}
        onPress={onSettings}
      >
        <View style={styles.buttonContent}>
          <Icon icon={Settings} size={iconSize.menu} color={colors.accent} />
          <Text style={styles.settingsText}>Réglages</Text>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { flex: 1, backgroundColor: colors.surface },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[4],
    paddingVertical: spacing[2],
  },
  headerTitle: {
    color: colors.textStrong,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.title,
  },
  newButton: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    marginHorizontal: spacing[3],
    marginVertical: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  newButtonText: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  /** The icon and the label of a full-width button of the menu, on one line. */
  buttonContent: { flexDirection: 'row', alignItems: 'center', gap: MENU_ICON_GAP },
  list: { flex: 1 },
  listContent: { paddingBottom: spacing[4] },
  group: { marginTop: spacing[3], paddingHorizontal: spacing[3] },
  groupTitle: {
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  row: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderRadius: radii.control,
  },
  activeRow: { backgroundColor: colors.userBubble },
  rowText: { color: colors.text, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  activeRowText: { color: colors.textStrong },
  settings: {
    minHeight: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[6],
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  settingsText: {
    flexShrink: 1,
    color: colors.text,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
});
