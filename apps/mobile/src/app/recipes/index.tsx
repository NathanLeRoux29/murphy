import {
  RECIPE_CATEGORIES,
  RECIPE_CATEGORY_LABELS,
  type RecipeCategory,
  type RecipeFilters,
  type RecipeSummary,
} from '@murphy/shared';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItem,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { recipesApi } from '../../api';
import { failureMessage, failureOf } from '../../api/errors';
import { BackButton } from '../../components/BackButton';
import { Icon } from '../../components/Icon';
import { ChefHat, Clock, Plus, RotateCcw, Search, Star, Users } from '../../components/icons';
import { RecipePhoto, RecipeStars } from '../../components/RecipeParts';
import { RecipeAddSheet, type RecipePhotoSource } from '../../components/RecipeSheets';
import {
  minutesLabel,
  QUICK_RECIPE_MINUTES,
  recipeTotalMinutes,
  servingsLabel,
} from '../../format/recipes';
import { CAMERA_DENIED, PHOTO_UNPREPARED } from '../../photos/notices';
import { pickFromGallery, takePhoto } from '../../photos/picker';
import { useSharedFilesStore } from '../../share/store';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** How long the search waits after the last key, in ms (design of #582). */
const SEARCH_DELAY_MS = 300;

/** The message made ready by « Depuis un lien »: the address is pasted after it. */
const RECIPE_LINK_MESSAGE = 'Garde cette recette ';

/** The message made ready with the photo of « Depuis une photo ». */
const RECIPE_PHOTO_MESSAGE = 'Garde cette recette';

/** The filters on, as the chips show them. */
interface Chips {
  favorites: boolean;
  again: boolean;
  quick: boolean;
  category: RecipeCategory | null;
}

const NO_CHIPS: Chips = { favorites: false, again: false, quick: false, category: null };

/** How the page's read stands: redone on focus and at each change of the search or filters. */
type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  /** `read` counts the reads: a photo that failed is tried again at each one. */
  | { stage: 'ready'; recipes: RecipeSummary[]; read: number };

/** The filters of the listing (`GET /recipes`) from the search and the chips. */
function filtersOf(search: string, chips: Chips): RecipeFilters {
  return {
    ...(search.trim() !== '' && { query: search.trim() }),
    ...(chips.category !== null && { category: chips.category }),
    ...(chips.favorites && { favorites: true }),
    ...(chips.again && { again: true }),
    ...(chips.quick && { maxMinutes: QUICK_RECIPE_MINUTES }),
  };
}

/**
 * Starts a new discussion with Murphy, its message ready and not sent, and the photo if any: the
 * way of a share to Murphy (`useShareReceiver` leads to « Nouvelle discussion »).
 */
function startRecipeDiscussion(text: string, photoUri?: string): void {
  useSharedFilesStore
    .getState()
    .receive(
      photoUri === undefined
        ? []
        : [{ uri: photoUri, name: 'recette.jpg', mimeType: 'image/jpeg', size: null }],
      text,
    );
}

/**
 * The Cuisine page (#586, mockup of the notebook, section 1): the search, in the titles and the
 * ingredients, the filters that combine, the recipes the most recently cooked or added first, the
 * empty notebook, and the « + » that adds one by hand, from a link or from a photo. The page is
 * read again each time it comes on focus, so that what changed meanwhile shows.
 */
export default function RecipesScreen() {
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [chips, setChips] = useState<Chips>(NO_CHIPS);
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  /** The presses of « Réessayer »: each one reads the page again. */
  const [retries, setRetries] = useState(0);
  const reads = useRef(0);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // La recherche part 300 ms après la dernière frappe.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query);
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [query]);

  // A read of the page: its filters, and the presses of « Réessayer », that each make a new one.
  const read = useMemo(
    () => ({ filters: filtersOf(search, chips), retries }),
    [search, chips, retries],
  );
  const filtered = Object.keys(read.filters).length > 0;

  useFocusEffect(
    useCallback(() => {
      let current = true;
      recipesApi.listRecipes(read.filters).then(
        (recipes) => {
          if (!current) return;
          reads.current += 1;
          setLoad({ stage: 'ready', recipes, read: reads.current });
        },
        (error: unknown) => {
          if (current) setLoad({ stage: 'failed', message: failureMessage(failureOf(error)) });
        },
      );
      return () => {
        current = false;
      };
    }, [read]),
  );

  function retry(): void {
    setLoad({ stage: 'loading' });
    setRetries((count) => count + 1);
  }

  async function fromPhoto(source: RecipePhotoSource): Promise<void> {
    setAdding(false);
    let picked: Awaited<ReturnType<typeof takePhoto>>;
    try {
      picked = source === 'camera' ? await takePhoto() : await pickFromGallery(1);
    } catch {
      setNotice(PHOTO_UNPREPARED);
      return;
    }
    if (picked.kind === 'denied') {
      setNotice(CAMERA_DENIED);
      return;
    }
    const [uri] = picked.kind === 'picked' ? picked.uris : [];
    if (uri !== undefined) startRecipeDiscussion(RECIPE_PHOTO_MESSAGE, uri);
  }

  const readCount = load.stage === 'ready' ? load.read : 0;
  const renderRow: ListRenderItem<RecipeSummary> = ({ item }) => (
    <RecipeRow summary={item} read={readCount} />
  );

  return (
    <View testID="recipes-screen" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <BackButton
          label="Retour"
          onPress={() => {
            router.back();
          }}
        />
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
          Cuisine
        </Text>
      </View>
      <View style={styles.tools}>
        <View style={styles.search}>
          <Icon icon={Search} size={iconSize.small} color={colors.textSecondary} />
          <TextInput
            testID="recipes-search"
            accessibilityLabel="Chercher une recette"
            style={styles.searchInput}
            value={query}
            onChangeText={setQuery}
            placeholder="Chercher une recette, un ingrédient…"
            placeholderTextColor={colors.textSecondary}
            returnKeyType="search"
          />
        </View>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chips}
          keyboardShouldPersistTaps="handled"
        >
          <Chip
            label="Favoris"
            icon={Star}
            on={chips.favorites}
            onPress={() => {
              setChips((shown) => ({ ...shown, favorites: !shown.favorites }));
            }}
          />
          <Chip
            label="À refaire"
            icon={RotateCcw}
            on={chips.again}
            onPress={() => {
              setChips((shown) => ({ ...shown, again: !shown.again }));
            }}
          />
          <Chip
            label={`≤ ${String(QUICK_RECIPE_MINUTES)} min`}
            icon={Clock}
            on={chips.quick}
            onPress={() => {
              setChips((shown) => ({ ...shown, quick: !shown.quick }));
            }}
          />
          {RECIPE_CATEGORIES.map((category) => (
            <Chip
              key={category}
              label={RECIPE_CATEGORY_LABELS[category]}
              on={chips.category === category}
              onPress={() => {
                setChips((shown) => ({
                  ...shown,
                  category: shown.category === category ? null : category,
                }));
              }}
            />
          ))}
        </ScrollView>
        {notice !== null && (
          <Text accessibilityLiveRegion="polite" style={styles.errorText}>
            {notice}
          </Text>
        )}
      </View>
      {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
      {load.stage === 'failed' && (
        <View style={styles.failed}>
          <Text testID="recipes-failed" accessibilityLiveRegion="polite" style={styles.errorText}>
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
      {load.stage === 'ready' && (
        <FlatList
          testID="recipes-content"
          data={load.recipes}
          keyExtractor={(summary) => summary.id}
          renderItem={renderRow}
          style={styles.body}
          // La place du + en bas : la dernière recette n'est jamais dessous.
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 96 }]}
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            filtered ? (
              <Text style={styles.noMatch}>Aucune recette ne correspond.</Text>
            ) : (
              <View style={styles.empty}>
                <Icon icon={ChefHat} size={40} color={colors.accent} />
                <Text style={styles.emptyTitle}>Ton carnet est vide</Text>
                <Text style={styles.emptyText}>
                  Demande une idée de plat à Murphy, envoie-lui le lien d’une recette ou une photo,
                  ou écris-la toi-même avec +.
                </Text>
              </View>
            )
          }
        />
      )}
      <Pressable
        testID="recipes-add"
        accessibilityRole="button"
        accessibilityLabel="Ajouter une recette"
        style={[styles.fab, { bottom: insets.bottom + spacing[4] }]}
        onPress={() => {
          setNotice(null);
          setAdding(true);
        }}
      >
        <Icon icon={Plus} size={24} color={colors.onPrimaryButton} />
      </Pressable>
      {adding && (
        <RecipeAddSheet
          onManual={() => {
            setAdding(false);
            router.push('/recipes/edit');
          }}
          onLink={() => {
            setAdding(false);
            startRecipeDiscussion(RECIPE_LINK_MESSAGE);
          }}
          onPhoto={(source) => {
            void fromPhoto(source);
          }}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </View>
  );
}

/** A filter of the page: on, it is violet. */
function Chip({
  label,
  icon,
  on,
  onPress,
}: {
  label: string;
  icon?: typeof Star;
  on: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: on }}
      // 36 px de haut comme la maquette ; la zone tactile atteint 44 px.
      hitSlop={4}
      style={[styles.chip, on && styles.chipOn]}
      onPress={onPress}
    >
      {icon !== undefined && (
        <Icon icon={icon} size={14} color={on ? colors.accent : colors.text} />
      )}
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </Pressable>
  );
}

/** What a row says to screen readers, in one go: the title, then the line under it. */
function rowLabel(summary: RecipeSummary, total: number | null): string {
  return [
    summary.title,
    total === null ? null : minutesLabel(total),
    servingsLabel(summary.servings),
    summary.rating === null
      ? RECIPE_CATEGORY_LABELS[summary.category]
      : `${String(summary.rating)} ${summary.rating === 1 ? 'étoile' : 'étoiles'} sur 5`,
    summary.again ? 'à refaire' : null,
  ]
    .filter((part) => part !== null)
    .join(', ');
}

/**
 * A recipe of the page: its photo or the book, its title, its time, its servings, its stars (or
 * its kind of dish before any), and « À refaire ». It opens the recipe.
 */
function RecipeRow({ summary, read }: { summary: RecipeSummary; read: number }) {
  const total = recipeTotalMinutes(summary);
  return (
    <Pressable
      testID="recipes-row"
      accessibilityRole="button"
      accessibilityLabel={rowLabel(summary, total)}
      style={styles.row}
      onPress={() => {
        router.push(`/recipes/${summary.id}`);
      }}
    >
      <RecipePhoto
        id={summary.id}
        hasPhoto={summary.hasPhoto}
        attempt={read}
        size={60}
        iconSize={24}
        testID="recipes-row-photo"
      />
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={styles.rowTitle}>
          {summary.title}
        </Text>
        <View style={styles.rowMeta}>
          {total !== null && (
            <View style={styles.metaItem}>
              <Icon icon={Clock} size={13} color={colors.textSecondary} />
              <Text style={styles.metaText}>{minutesLabel(total)}</Text>
            </View>
          )}
          <View style={styles.metaItem}>
            <Icon icon={Users} size={13} color={colors.textSecondary} />
            <Text style={styles.metaText}>{servingsLabel(summary.servings)}</Text>
          </View>
          {summary.rating === null ? (
            <Text style={styles.metaText}>{RECIPE_CATEGORY_LABELS[summary.category]}</Text>
          ) : (
            <RecipeStars rating={summary.rating} size={13} />
          )}
          {summary.again && <Text style={styles.again}>À refaire</Text>}
        </View>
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
  },
  title: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.heading,
  },
  tools: { paddingHorizontal: spacing[4], gap: spacing[2], paddingBottom: spacing[2] },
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
  chips: { gap: 6 },
  chip: {
    minHeight: 36,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: 999,
  },
  chipOn: { backgroundColor: colors.accentDim, borderColor: colors.accentBorder },
  chipText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  chipTextOn: { color: colors.accent },
  body: { flex: 1 },
  content: { paddingHorizontal: spacing[4], paddingTop: spacing[2], gap: spacing[2] },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    paddingHorizontal: spacing[4],
  },
  failed: { paddingHorizontal: spacing[4], gap: spacing[3] },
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
  row: {
    minHeight: 76,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    padding: spacing[2],
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  rowMeta: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: 10,
    marginTop: 2,
  },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  metaText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  again: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  noMatch: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    textAlign: 'center',
    paddingTop: spacing[10],
  },
  empty: {
    alignItems: 'center',
    gap: spacing[2],
    paddingTop: spacing[12],
    paddingHorizontal: spacing[5],
  },
  emptyTitle: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: 17 },
  emptyText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
    textAlign: 'center',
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
