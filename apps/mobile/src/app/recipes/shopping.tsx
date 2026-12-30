import { shoppingItemText, weekStart, type ShoppingNeedResponse } from '@murphy/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { mealsApi } from '../../api';
import { failureMessage, failureOf } from '../../api/errors';
import { AisleTitle } from '../../components/AisleTitle';
import { Icon } from '../../components/Icon';
import { Check, ShoppingCart, X } from '../../components/icons';
import { useFocusLoad } from '../../components/useFocusLoad';
import { localDateOf } from '../../format/greetings';
import { shoppingHeadLabel } from '../../format/meals';
import {
  aisleGroups,
  shoppingAddedLabel,
  shoppingAddLabel,
  shoppingAmount,
} from '../../format/shopping';
import { dayParam } from '../../navigation/params';
import { useNoticeStore } from '../../state/notice';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** A need of the screen, with its place in the server's answer: the key of its check. */
interface Row extends ShoppingNeedResponse {
  key: string;
}

/** Leaves the screen: back where it was opened from, or to the Cuisine page without a way back. */
function leave(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/recipes');
}

/**
 * « Faire les courses » (#601, mockup section 3): the ingredients of the recipe meals of a week
 * (`start`, its Monday, in the address), from today on, added up and grouped by aisle, those
 * without one last. Everything comes checked but the pantry staples (salt, spices…); a grey line
 * says which recipes each comes from. « Ajouter N éléments aux courses » sends the checked ones to
 * the list « Courses »; the screen then closes on « 6 ajoutés, 1 mis à jour » and « Voir la liste ».
 * The address may come from the tab Semaine or from a card of Murphy (#602).
 */
export default function ShoppingScreen() {
  const params = useLocalSearchParams<{ start?: string }>();
  const insets = useSafeAreaInsets();
  // The phone's day, read once: the needs are counted from it.
  const [today] = useState(() => localDateOf(new Date()));
  const start = weekStart(dayParam(params.start) ?? today);
  const read = useCallback(() => mealsApi.getShopping(start, today), [start, today]);
  const { load, retry } = useFocusLoad(read);
  // The checks the owner changed, by need, for the needs `of` (their names, in order): the
  // others follow `staple`. A read that gives other needs (back on the screen) starts again from
  // there; the same needs (« Réessayer ») keep them.
  const [changed, setChanged] = useState<{ of: string; checks: ReadonlyMap<string, boolean> }>({
    of: '',
    checks: new Map(),
  });
  const [sending, setSending] = useState(false);
  // Tenu à jour aussitôt : un second appui dans la même image n'envoie rien.
  const sendingNow = useRef(false);
  const [error, setError] = useState<string | null>(null);

  const rows: Row[] =
    load.stage === 'ready'
      ? load.value.needs.map((need, index) => ({ ...need, key: `${String(index)}:${need.name}` }))
      : [];
  const groups = aisleGroups(rows);
  const needsOf = JSON.stringify(rows.map((row) => row.name));
  const checks = changed.of === needsOf ? changed.checks : new Map<string, boolean>();
  const isChecked = (row: Row): boolean => checks.get(row.key) ?? !row.staple;
  // In the order they are shown: by aisle.
  const checked = groups.flatMap((group) => group.items.filter(isChecked));

  function toggle(row: Row): void {
    setChanged((current) => {
      const base = current.of === needsOf ? current.checks : new Map<string, boolean>();
      const was = base.get(row.key) ?? !row.staple;
      return { of: needsOf, checks: new Map(base).set(row.key, !was) };
    });
    setError(null);
  }

  async function send(): Promise<void> {
    if (sendingNow.current || checked.length === 0) return;
    sendingNow.current = true;
    setSending(true);
    setError(null);
    try {
      const outcome = await mealsApi.addShopping(
        checked.map(({ quantity, unit, name, aisle }) => ({ quantity, unit, name, aisle })),
      );
      useNoticeStore.getState().show({
        text: shoppingAddedLabel(outcome.added, outcome.updated),
        action: { label: 'Voir la liste', href: `/lists/${outcome.listId}` },
      });
      leave();
    } catch (failure) {
      setError(failureMessage(failureOf(failure)));
      sendingNow.current = false;
      setSending(false);
    }
  }

  const ready = load.stage === 'ready';
  const nothing = ready && rows.length === 0;
  const addLabel = shoppingAddLabel(checked.length);
  const off = sending || checked.length === 0;

  return (
    <View testID="shopping-screen" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fermer"
          style={styles.headerButton}
          onPress={leave}
        >
          <Icon icon={X} size={iconSize.header} color={colors.textStrong} />
        </Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
          Faire les courses
        </Text>
      </View>
      {load.stage === 'loading' && <Text style={[styles.hint, styles.padded]}>Chargement…</Text>}
      {load.stage === 'failed' && (
        <View style={[styles.failed, styles.padded]}>
          <Text accessibilityLiveRegion="polite" style={styles.errorText}>
            {load.message}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Réessayer"
            style={styles.retryButton}
            onPress={retry}
          >
            <Text style={styles.retryText}>Réessayer</Text>
          </Pressable>
        </View>
      )}
      {ready && (
        <ScrollView style={styles.body} contentContainerStyle={styles.content}>
          {nothing ? (
            <Text style={styles.empty}>
              {load.value.meals === 0
                ? 'Aucune recette à venir cette semaine : rien à acheter.'
                : 'Ces recettes n’ont pas d’ingrédients : rien à acheter.'}
            </Text>
          ) : (
            <Text style={styles.hint}>
              {`${shoppingHeadLabel(load.value.meals, load.value.from, load.value.start)} · décoche ce que tu as déjà`}
            </Text>
          )}
          {groups.map((group) => (
            <View key={group.aisle ?? 'none'} testID="shopping-aisle">
              <AisleTitle label={group.label} />
              {group.items.map((row) => (
                <NeedRow
                  key={row.key}
                  row={row}
                  checked={isChecked(row)}
                  onPress={() => {
                    toggle(row);
                  }}
                />
              ))}
            </View>
          ))}
        </ScrollView>
      )}
      {ready && !nothing && (
        <View style={[styles.bottom, { paddingBottom: insets.bottom + spacing[3] }]}>
          {error !== null && (
            <Text accessibilityLiveRegion="polite" style={styles.errorText}>
              {error}
            </Text>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={addLabel}
            accessibilityState={{ disabled: off, busy: sending }}
            disabled={off}
            style={[styles.add, off && styles.off]}
            onPress={() => {
              void send();
            }}
          >
            <Icon icon={ShoppingCart} size={iconSize.small} color={colors.onPrimaryButton} />
            <Text style={styles.addText}>{addLabel}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** A need: its box, its quantity in bold and its name, and the recipes it comes from, in grey. */
function NeedRow({ row, checked, onPress }: { row: Row; checked: boolean; onPress: () => void }) {
  const amount = shoppingAmount(row);
  const from = row.from.join(', ');
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={from === '' ? shoppingItemText(row) : `${shoppingItemText(row)}, ${from}`}
      accessibilityState={{ checked }}
      style={styles.need}
      onPress={onPress}
    >
      <View style={[styles.box, checked && styles.boxOn]}>
        {checked && <Icon icon={Check} size={iconSize.small} color={colors.onPrimaryButton} />}
      </View>
      <View style={styles.needText}>
        <Text style={[styles.needName, !checked && styles.needOff]}>
          {amount !== null && <Text style={styles.amount}>{amount}</Text>}
          {amount !== null && ' '}
          {row.name}
        </Text>
        {from !== '' && <Text style={styles.from}>{from}</Text>}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingLeft: spacing[1],
    paddingRight: spacing[2],
    paddingBottom: spacing[2],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
  },
  padded: { padding: spacing[4] },
  body: { flex: 1 },
  content: { padding: spacing[4], gap: spacing[3] },
  hint: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  empty: {
    paddingTop: spacing[10],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    textAlign: 'center',
  },
  failed: { gap: spacing[3] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  retryButton: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    alignSelf: 'flex-start',
    paddingHorizontal: spacing[4],
  },
  retryText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  need: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingVertical: spacing[1],
  },
  box: {
    width: 24,
    height: 24,
    borderRadius: radii.control,
    borderWidth: 2,
    borderColor: colors.textSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  boxOn: { backgroundColor: colors.accent, borderColor: colors.accent },
  needText: { flex: 1 },
  needName: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  needOff: { color: colors.textSecondary },
  amount: { fontFamily: fontFamily.bold },
  from: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  bottom: {
    gap: spacing[2],
    paddingHorizontal: spacing[4],
    paddingTop: spacing[2],
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  add: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[4],
    borderRadius: radii.card,
    backgroundColor: colors.primaryButton,
  },
  addText: { color: colors.onPrimaryButton, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  off: { opacity: 0.4 },
});
