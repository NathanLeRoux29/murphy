import { PANTRY_PLACE_LABELS, type PantryItem } from '@murphy/shared';
import { useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { localDateOf } from '../format/greetings';
import {
  keptPantryLabel,
  pantryDue,
  pantryQuantityLabel,
  pantryRowLabel,
  pantrySections,
  type PantryDueTone,
} from '../format/pantry';
import { pantryCopy } from '../pantry/copy';
import { readPantry } from '../pantry/offline';
import { useConversationStore } from '../state/conversations';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { isOffline } from '../training/offline';
import { Icon } from './Icon';
import { Plus, Refrigerator, Search } from './icons';
import { OfflineBand, useOffline, useOwnOfflineBand, useRereadOnReconnect } from './OfflineBand';
import { PANTRY_PLACE_ICONS, PantryAddSheet, PantryItemSheet } from './PantrySheets';
import { RefreshFailed } from './RefreshFailed';
import { useFocusLoad } from './useFocusLoad';

/** The stock shown, and when its copy was kept (`null` for what the server just gave). */
interface StockRead {
  items: PantryItem[];
  keptAt: string | null;
}

/** The copy of the stock kept on the phone, if any. */
async function stockFromCopy(): Promise<StockRead | null> {
  const copy = await pantryCopy.read();
  return copy === null ? null : { items: copy.value, keptAt: copy.savedAt };
}

/** Reads the stock from the server and keeps it on the phone; out of reach, reads that copy. */
async function readStock(): Promise<StockRead> {
  const started = pantryCopy.startRead();
  try {
    const items = await readPantry((api) => api.list());
    void pantryCopy.keep(started, items);
    return { items, keptAt: null };
  } catch (error) {
    const kept = isOffline(error) ? await stockFromCopy() : null;
    if (kept === null) throw error;
    return kept;
  }
}

/** The copy, shown at once when the server is already out of reach. */
function previewStock(): Promise<StockRead | null> {
  return useConversationStore.getState().connectivity === 'offline'
    ? stockFromCopy()
    : Promise.resolve(null);
}

/** The colours of a pill of a date: red past, yellow today and tomorrow, grey later. */
const DUE_COLORS: Readonly<Record<PantryDueTone, { color: string; backgroundColor: string }>> = {
  past: { color: colors.dangerSoft, backgroundColor: colors.dangerBackground },
  soon: { color: colors.warning, backgroundColor: colors.warningBackground },
  later: { color: colors.textSecondary, backgroundColor: colors.userBubble },
};

/**
 * The tab Placard of the Cuisine page (#619, mockup part 1): the products in three sections —
 * Frigo, Congélateur, Placard — each with its icon and its count, those with a date first; a row
 * a product, its name, its quantity and the pill of its date. The loupe of the page (`query`)
 * filters by name; the « + » opens « Ajouter au placard »; a row opens the sheet
 * of its product. The empty stock says where the products come from. Read again on focus and
 * after each change. Without the network, the stock is read from its copy under the band « Hors
 * connexion », and nothing can be changed.
 */
export function PantryTab({
  query,
  onQueryChange,
}: {
  /** The search of the loupe; `null` while it is closed. */
  query: string | null;
  onQueryChange: (query: string) => void;
}) {
  const insets = useSafeAreaInsets();
  const { load, retry, reread } = useFocusLoad(readStock, previewStock);
  const offline = useOffline();
  useOwnOfflineBand();
  useRereadOnReconnect(reread);
  const [open, setOpen] = useState<PantryItem | null>(null);
  const [adding, setAdding] = useState(false);
  const today = localDateOf(new Date());

  const shown = load.stage === 'ready' ? load.value : null;
  const editable = shown?.keptAt === null && !offline;
  const items = shown?.items ?? [];
  const sections = pantrySections(items, query ?? '');
  const changed = useCallback(() => {
    reread();
  }, [reread]);

  return (
    <View testID="pantry-tab" style={styles.tab}>
      <ScrollView
        style={styles.body}
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 96 }]}
        keyboardShouldPersistTaps="handled"
      >
        {offline && (
          <OfflineBand detail={shown?.keptAt == null ? null : keptPantryLabel(shown.keptAt)} />
        )}
        {query !== null && (
          <View style={styles.search}>
            <Icon icon={Search} size={iconSize.small} color={colors.textSecondary} />
            <TextInput
              accessibilityLabel="Nom du produit cherché"
              style={styles.searchInput}
              value={query}
              onChangeText={onQueryChange}
              placeholder="Chercher un produit…"
              placeholderTextColor={colors.textSecondary}
              autoFocus
              returnKeyType="search"
            />
          </View>
        )}
        {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
        {load.stage === 'failed' && (
          <View style={styles.failed}>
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
        {load.stage === 'ready' && load.refreshFailed === true && !offline && (
          <RefreshFailed onRetry={retry} />
        )}
        {shown !== null && items.length === 0 && (
          <View testID="pantry-empty" style={styles.empty}>
            <Icon icon={Refrigerator} size={40} color={colors.accent} />
            <Text style={styles.emptyTitle}>Rien dans le placard</Text>
            <Text style={styles.emptyText}>
              Ce que tu coches « acheté » dans Courses arrive ici tout seul. Tu peux aussi prendre
              ton frigo ou ton ticket en photo et l’envoyer à Murphy.
            </Text>
            {editable && (
              <Pressable
                testID="pantry-add-first"
                accessibilityRole="button"
                accessibilityLabel="Ajouter un produit"
                style={styles.wide}
                onPress={() => {
                  setAdding(true);
                }}
              >
                <Icon icon={Plus} size={iconSize.small} color={colors.onPrimaryButton} />
                <Text style={styles.wideText}>Ajouter un produit</Text>
              </Pressable>
            )}
          </View>
        )}
        {items.length > 0 && sections.length === 0 && (
          <Text style={styles.noMatch}>Aucun produit ne correspond.</Text>
        )}
        {sections.map((section) => (
          <View
            key={section.place}
            testID={`pantry-section-${section.place}`}
            style={styles.section}
          >
            <View style={styles.place}>
              <Icon icon={PANTRY_PLACE_ICONS[section.place]} size={16} color={colors.accent} />
              <Text accessibilityRole="header" style={styles.placeName}>
                {PANTRY_PLACE_LABELS[section.place]}
              </Text>
              <Text style={styles.count}>{String(section.items.length)}</Text>
            </View>
            {section.items.map((item) => (
              <PantryRow
                key={item.id}
                item={item}
                today={today}
                onPress={
                  editable
                    ? () => {
                        setOpen(item);
                      }
                    : null
                }
              />
            ))}
          </View>
        ))}
      </ScrollView>
      {editable && items.length > 0 && (
        <Pressable
          testID="pantry-add"
          accessibilityRole="button"
          accessibilityLabel="Ajouter au placard"
          style={[styles.fab, { bottom: insets.bottom + spacing[4] }]}
          onPress={() => {
            setAdding(true);
          }}
        >
          <Icon icon={Plus} size={24} color={colors.onPrimaryButton} />
        </Pressable>
      )}
      {open !== null && (
        <PantryItemSheet
          item={open}
          onChanged={changed}
          onClose={() => {
            setOpen(null);
          }}
        />
      )}
      {adding && (
        <PantryAddSheet
          today={today}
          onAdded={changed}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </View>
  );
}

/**
 * A product of the stock: its name, its quantity and the pill of its date. It opens its sheet;
 * without `onPress` (no network), it is only read.
 */
function PantryRow({
  item,
  today,
  onPress,
}: {
  item: PantryItem;
  today: string;
  onPress: (() => void) | null;
}) {
  const quantity = pantryQuantityLabel(item);
  const due = pantryDue(item.expiresOn, today);
  const content = (
    <>
      <Text numberOfLines={1} style={styles.name}>
        {item.name}
      </Text>
      {quantity !== '' && <Text style={styles.quantity}>{quantity}</Text>}
      {due !== null && <Text style={[styles.due, DUE_COLORS[due.tone]]}>{due.label}</Text>}
    </>
  );
  const label = pantryRowLabel(item, today);
  if (onPress === null) {
    return (
      <View testID="pantry-row" accessible accessibilityLabel={label} style={styles.row}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      testID="pantry-row"
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.row}
      onPress={onPress}
    >
      {content}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  tab: { flex: 1 },
  body: { flex: 1 },
  content: { paddingHorizontal: spacing[4], gap: spacing[3] },
  search: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.bubble,
    backgroundColor: colors.surface,
  },
  searchInput: {
    flex: 1,
    minHeight: MIN_TOUCH,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  hint: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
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
  empty: { alignItems: 'center', gap: spacing[2], paddingTop: spacing[10] },
  emptyTitle: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: 17 },
  emptyText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    textAlign: 'center',
    paddingBottom: spacing[2],
  },
  wide: {
    minHeight: 48,
    alignSelf: 'stretch',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    borderRadius: radii.card,
    backgroundColor: colors.primaryButton,
  },
  wideText: { color: colors.onPrimaryButton, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  noMatch: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    textAlign: 'center',
    paddingTop: spacing[10],
  },
  section: { gap: spacing[2] },
  place: { flexDirection: 'row', alignItems: 'center', gap: spacing[2], marginTop: spacing[1] },
  placeName: {
    flex: 1,
    color: colors.textSecondary,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.caption,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  count: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
  },
  name: {
    flex: 1,
    minWidth: 0,
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  quantity: { color: colors.text, fontFamily: fontFamily.bold, fontSize: fontSize.caption },
  due: {
    overflow: 'hidden',
    paddingHorizontal: spacing[2],
    paddingVertical: 2,
    borderRadius: 999,
    fontFamily: fontFamily.bold,
    fontSize: 12,
  },
  fab: {
    position: 'absolute',
    right: spacing[4],
    width: 56,
    height: 56,
    borderRadius: 16,
    backgroundColor: colors.primaryButton,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
