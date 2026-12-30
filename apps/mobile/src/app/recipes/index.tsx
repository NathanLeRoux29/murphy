import { RECIPE_CATEGORIES, RECIPE_CATEGORY_LABELS, type RecipeSummary } from '@murphy/shared';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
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
import { FilterChip } from '../../components/FilterChip';
import { Icon } from '../../components/Icon';
import {
  ChefHat,
  Clock,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Star,
  Users,
} from '../../components/icons';
import { MealWeek } from '../../components/MealWeek';
import { PantryTab } from '../../components/PantryTab';
import { RecipePhoto, RecipeStars } from '../../components/RecipeParts';
import { RecipeAddSheet, type RecipePhotoSource } from '../../components/RecipeSheets';
import { Tabs } from '../../components/Tabs';
import {
  NO_RECIPE_CHIPS,
  recipeFiltersOf,
  useDebouncedSearch,
  type RecipeChips,
} from '../../components/recipeSearch';
import { useCuisineTab } from '../../components/useCuisineTab';
import {
  minutesLabel,
  QUICK_RECIPE_MINUTES,
  recipeSummaryLabel,
  recipeTotalMinutes,
  servingsLabel,
} from '../../format/recipes';
import { CAMERA_DENIED, PHOTO_UNPREPARED } from '../../photos/notices';
import { pickFromGallery, takePhoto } from '../../photos/picker';
import { RECIPE_LINK_MESSAGE, useSharedFilesStore } from '../../share/store';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** The message made ready with the photo of « Depuis une photo ». */
const RECIPE_PHOTO_MESSAGE = 'Garde cette recette';

/** The tabs of the page, in their order (#600). */
const TABS = [
  { key: 'notebook', label: 'Carnet' },
  { key: 'week', label: 'Semaine' },
  { key: 'pantry', label: 'Placard' },
] as const;

/** How the page's read stands: redone on focus and at each change of the search or filters. */
type Load =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  /** `read` counts the reads: a photo that failed is tried again at each one. */
  | { stage: 'ready'; recipes: RecipeSummary[]; read: number };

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
 * read again each time it comes on focus, so that what changed meanwhile shows. Three tabs:
 * « Carnet », the notebook, « Semaine », the meals of the week (#600), and « Placard », the stock
 * (#619); the tab opened is kept.
 */
export default function RecipesScreen() {
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useCuisineTab();
  // « Voir la semaine » (une bulle de Murphy, la notification « Ce soir », #602) ouvre l'onglet
  // Semaine, quel que soit celui retenu ; `?tab=pantry` ouvre de même le Placard (#619).
  const { tab: asked } = useLocalSearchParams<{ tab?: string }>();
  useEffect(() => {
    if (asked === 'week' || asked === 'pantry') setTab(asked);
  }, [asked, setTab]);
  /** The search of the tab Placard: its field shows while it is not `null`. */
  const [pantryQuery, setPantryQuery] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  // La recherche part 300 ms après la dernière frappe.
  const search = useDebouncedSearch(query);
  const [chips, setChips] = useState<RecipeChips>(NO_RECIPE_CHIPS);
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  /** The presses of « Réessayer »: each one reads the page again. */
  const [retries, setRetries] = useState(0);
  const reads = useRef(0);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // A read of the page: its filters, and the presses of « Réessayer », that each make a new one.
  const read = useMemo(
    () => ({ filters: recipeFiltersOf(search, chips), retries }),
    [search, chips, retries],
  );
  const filtered = Object.keys(read.filters).length > 0;

  useFocusEffect(
    useCallback(() => {
      // The notebook is read only while its tab is open.
      if (tab !== 'notebook') return undefined;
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
    }, [read, tab]),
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
        {tab === 'week' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Réglages de la Cuisine"
            style={styles.headerButton}
            onPress={() => {
              router.push('/recipes/settings');
            }}
          >
            <Icon icon={SlidersHorizontal} size={iconSize.header} color={colors.textStrong} />
          </Pressable>
        )}
        {tab === 'pantry' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Chercher un produit"
            accessibilityState={{ selected: pantryQuery !== null }}
            style={styles.headerButton}
            onPress={() => {
              setPantryQuery((shown) => (shown === null ? '' : null));
            }}
          >
            <Icon
              icon={Search}
              size={iconSize.header}
              color={pantryQuery === null ? colors.textStrong : colors.accent}
            />
          </Pressable>
        )}
      </View>
      <View style={styles.tabs}>
        <Tabs testID="recipes-tabs" tabs={TABS} tab={tab} onChange={setTab} />
      </View>
      {tab === 'week' && <MealWeek />}
      {tab === 'pantry' && <PantryTab query={pantryQuery} onQueryChange={setPantryQuery} />}
      {tab === 'notebook' && (
        <>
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
              <FilterChip
                label="Favoris"
                icon={Star}
                on={chips.favorites}
                onPress={() => {
                  setChips((shown) => ({ ...shown, favorites: !shown.favorites }));
                }}
              />
              <FilterChip
                label="À refaire"
                icon={RotateCcw}
                on={chips.again}
                onPress={() => {
                  setChips((shown) => ({ ...shown, again: !shown.again }));
                }}
              />
              <FilterChip
                label={`≤ ${String(QUICK_RECIPE_MINUTES)} min`}
                icon={Clock}
                on={chips.quick}
                onPress={() => {
                  setChips((shown) => ({ ...shown, quick: !shown.quick }));
                }}
              />
              {RECIPE_CATEGORIES.map((category) => (
                <FilterChip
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
              <Text
                testID="recipes-failed"
                accessibilityLiveRegion="polite"
                style={styles.errorText}
              >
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
                      Demande une idée de plat à Murphy, envoie-lui le lien d’une recette ou une
                      photo, ou écris-la toi-même avec +.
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
        </>
      )}
    </View>
  );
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
      accessibilityLabel={recipeSummaryLabel(summary)}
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
  headerButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabs: { paddingHorizontal: spacing[4], paddingBottom: spacing[3] },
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
