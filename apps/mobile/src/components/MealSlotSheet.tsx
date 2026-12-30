import {
  addDays,
  DEFAULT_MEAL_SETTINGS,
  MAX_MEAL_TEXT_LENGTH,
  MAX_RECIPE_SERVINGS,
  MIN_RECIPE_SERVINGS,
  type Meal,
  type MealSlot,
  type MealSlotPutRequest,
  type RecipeSummary,
} from '@murphy/shared';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { mealsApi, recipesApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import {
  hasLeftovers,
  leftoversCandidates,
  leftoversChoiceLabel,
  leftoversGoneLabel,
  leftoversHint,
  leftoversNote,
  leftoversOfLabel,
  slotSheetTitle,
} from '../format/meals';
import {
  minutesLabel,
  QUICK_RECIPE_MINUTES,
  recipeSummaryLabel,
  recipeTotalMinutes,
  servingsLabel,
} from '../format/recipes';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { FilterChip } from './FilterChip';
import { Icon } from './Icon';
import {
  Check,
  ChefHat,
  Clock,
  Minus,
  Package,
  Pencil,
  Plus,
  Repeat,
  RotateCcw,
  Search,
  Star,
} from './icons';
import { openRecipeScreen, RecipePhoto } from './RecipeParts';
import {
  NO_RECIPE_CHIPS,
  recipeFiltersOf,
  useDebouncedSearch,
  type RecipeChips,
} from './recipeSearch';

/** The most recipes the sheet proposes at once. */
const MAX_CHOICES = 6;

/**
 * What the sheet shows: the slot (`view`), the notebook to choose from (`choose`), a meal written
 * (`text`), the meals leftovers can come from (`leftovers`), or the confirmation of a slot whose
 * leftovers would go with it (`confirm`).
 */
type Mode = 'view' | 'choose' | 'text' | 'leftovers' | 'confirm';

/** How the recipes to choose from stand. */
type Choices =
  | { stage: 'loading' }
  | { stage: 'failed'; message: string }
  | { stage: 'ready'; recipes: RecipeSummary[] };

function messageOf(error: unknown): string {
  return failureMessage(failureOf(error));
}

/**
 * The recipes proposed without a search: « à refaire » first, then those not cooked for the
 * longest (the listing gives the most recently cooked or added first).
 */
async function suggestions(): Promise<RecipeSummary[]> {
  const [again, all] = await Promise.all([
    recipesApi.listRecipes({ again: true }),
    recipesApi.listRecipes({}),
  ]);
  const seen = new Set(again.map((recipe) => recipe.id));
  return [...again, ...[...all].reverse().filter((recipe) => !seen.has(recipe.id))];
}

/**
 * Whether the server refused a write because the slot has leftovers planned that the week shown
 * does not hold (a pizza on Sunday evening, its leftovers on Monday): `409`. Emptying, or putting a
 * recipe or a text, is refused with `409` for that alone; leftovers can be refused for other
 * reasons (too far), told apart by the server's message, which asks to confirm.
 */
function refusedForLeftovers(failure: unknown, content?: MealSlotPutRequest): boolean {
  const reason = failureOf(failure);
  if (reason.kind !== 'server' || reason.status !== 409) return false;
  return (
    content === undefined || !('leftoversOf' in content) || reason.message.includes('confirme')
  );
}

export interface MealSlotSheetProps {
  date: string;
  meal: Meal;
  /** The slot as the week shows it; `null` when it is empty. */
  slot: MealSlot | null;
  /** The slots of the week shown: the leftovers a slot gives, and those it can take. */
  slots: readonly MealSlot[];
  /** The Monday of the week shown. */
  weekStart: string;
  /** A slot was written: the week is read again. */
  onChanged: () => void;
  onClose: () => void;
}

/**
 * The sheet of a slot of the week (#600, mockup section 2). Empty, it proposes the notebook — « à
 * refaire » first, then what was not cooked for long, a search and its filters — a meal written
 * without a recipe, or leftovers of a meal of the 3 days before. Filled, it shows the recipe and
 * its servings (− / +), what is kept for leftovers, « Cuisiner » (the cooking mode for all the
 * servings cooked), « Ouvrir la recette », « Changer » and « Vider », confirmed when leftovers
 * would go with it.
 */
export function MealSlotSheet({
  date,
  meal,
  slot,
  slots,
  weekStart,
  onChanged,
  onClose,
}: MealSlotSheetProps) {
  const [shown, setShown] = useState<MealSlot | null>(slot);
  const [mode, setMode] = useState<Mode>(slot === null ? 'choose' : 'view');
  /** What the confirmation is for. */
  const [confirming, setConfirming] = useState<'clear' | 'change'>('clear');
  /** A slot with leftovers is replaced, its leftovers with it, once confirmed. */
  const [withLeftovers, setWithLeftovers] = useState(false);
  /** The content the server refused for leftovers it knew of: sent again once confirmed. */
  const [pending, setPending] = useState<MealSlotPutRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function show(next: Mode): void {
    setError(null);
    setMode(next);
  }

  /**
   * Runs a write; the slot it gives is shown (`null`: the slot is empty, the sheet closes). A
   * refusal `onLeftovers` takes (it gives `true`) is not said as a failure.
   */
  async function write(
    job: () => Promise<MealSlot | null>,
    onLeftovers?: (failure: unknown) => boolean,
  ): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const written = await job();
      setBusy(false);
      onChanged();
      if (written === null) {
        onClose();
        return;
      }
      setShown(written);
      setWithLeftovers(false);
      setPending(null);
      setMode('view');
    } catch (failure) {
      setBusy(false);
      if (onLeftovers?.(failure) !== true) setError(messageOf(failure));
    }
  }

  function put(content: MealSlotPutRequest, confirmed = withLeftovers): void {
    void write(
      () => mealsApi.putSlot(date, meal, content, confirmed ? { withLeftovers: true } : undefined),
      (failure) => {
        if (confirmed || !refusedForLeftovers(failure, content)) return false;
        setPending(content);
        setConfirming('change');
        show('confirm');
        return true;
      },
    );
  }

  function clear(confirmed: boolean): void {
    void write(
      async () => {
        await mealsApi.clearSlot(date, meal, confirmed ? { withLeftovers: true } : undefined);
        return null;
      },
      (failure) => {
        if (confirmed || !refusedForLeftovers(failure)) return false;
        setConfirming('clear');
        show('confirm');
        return true;
      },
    );
  }

  function change(): void {
    if (shown !== null && hasLeftovers(shown, slots)) {
      setConfirming('change');
      show('confirm');
      return;
    }
    show('choose');
  }

  function askClear(): void {
    if (shown !== null && hasLeftovers(shown, slots)) {
      setConfirming('clear');
      show('confirm');
      return;
    }
    clear(false);
  }

  return (
    <BottomSheet
      testID="meal-slot-sheet"
      title={slotSheetTitle(date, meal)}
      atTop={mode === 'choose' || mode === 'text'}
      onClose={onClose}
    >
      {mode === 'view' && shown !== null && (
        <FilledSlot
          slot={shown}
          slots={slots}
          busy={busy}
          onServings={(servings) => {
            void write(() => mealsApi.setServings(date, meal, servings));
          }}
          onClose={onClose}
          onChange={change}
          onClear={askClear}
        />
      )}
      {mode === 'choose' && (
        <ChooseRecipe
          busy={busy}
          onRecipe={(recipe) => {
            put({ recipeId: recipe.id });
          }}
          onText={() => {
            show('text');
          }}
          onLeftovers={() => {
            show('leftovers');
          }}
        />
      )}
      {mode === 'text' && (
        <WriteMeal
          initial={shown?.text ?? ''}
          busy={busy}
          onSave={(text) => {
            put({ text });
          }}
        />
      )}
      {mode === 'leftovers' && (
        <ChooseLeftovers
          date={date}
          meal={meal}
          slots={slots}
          weekStart={weekStart}
          busy={busy}
          onChoose={(origin, servings) => {
            put({ leftoversOf: origin.id, servings });
          }}
        />
      )}
      {mode === 'confirm' && shown !== null && (
        <View style={styles.block}>
          <Text style={sheetStyles.body}>{leftoversGoneLabel(shown, slots)}</Text>
          <View style={sheetStyles.choices}>
            <SheetAction
              label="Annuler"
              onPress={() => {
                setPending(null);
                show('view');
              }}
            />
            {confirming === 'clear' ? (
              <SheetAction
                label="Vider avec les restes"
                danger
                busy={busy}
                onPress={() => {
                  clear(true);
                }}
              />
            ) : (
              <SheetAction
                label="Changer avec les restes"
                danger
                busy={busy}
                onPress={() => {
                  if (pending !== null) {
                    put(pending, true);
                    return;
                  }
                  setWithLeftovers(true);
                  show('choose');
                }}
              />
            )}
          </View>
        </View>
      )}
      <SheetError message={error} testID="meal-slot-error" />
    </BottomSheet>
  );
}

/** A slot filled: its recipe, its text or its leftovers, and what can be done with it. */
function FilledSlot({
  slot,
  slots,
  busy,
  onServings,
  onClose,
  onChange,
  onClear,
}: {
  slot: MealSlot;
  slots: readonly MealSlot[];
  busy: boolean;
  onServings: (servings: number) => void;
  onClose: () => void;
  onChange: () => void;
  onClear: () => void;
}) {
  const { recipe, leftoversOf } = slot;
  const servings = recipe?.servings ?? leftoversOf?.servings ?? null;
  const note = leftoversNote(slot, slots);
  return (
    <View style={styles.block}>
      {recipe !== null && (
        <View style={styles.recipe}>
          <RecipePhoto id={recipe.id} hasPhoto={recipe.hasPhoto} size={56} iconSize={22} />
          <View style={styles.recipeText}>
            <Text numberOfLines={2} style={styles.recipeTitle}>
              {recipe.title}
            </Text>
            {recipe.totalMinutes !== null && (
              <View style={styles.meta}>
                <Icon icon={Clock} size={13} color={colors.textSecondary} />
                <Text style={styles.metaText}>{minutesLabel(recipe.totalMinutes)}</Text>
              </View>
            )}
          </View>
        </View>
      )}
      {slot.text !== null && <Text style={styles.freeText}>{slot.text}</Text>}
      {leftoversOf !== null && (
        <View style={styles.leftovers}>
          <Icon icon={Package} size={iconSize.medium} color={colors.accent} />
          <Text style={styles.recipeTitle}>{leftoversOfLabel(leftoversOf)}</Text>
        </View>
      )}
      {servings !== null && (
        <View style={styles.servingsRow}>
          <Text style={styles.servingsKey}>Parts</Text>
          <View style={styles.stepper}>
            <StepButton
              label="Une part de moins"
              icon={Minus}
              disabled={busy || servings <= MIN_RECIPE_SERVINGS}
              onPress={() => {
                onServings(servings - 1);
              }}
            />
            <Text testID="meal-servings" style={styles.servingsValue}>
              {servingsLabel(servings)}
            </Text>
            <StepButton
              label="Une part de plus"
              icon={Plus}
              disabled={busy || servings >= MAX_RECIPE_SERVINGS}
              onPress={() => {
                onServings(servings + 1);
              }}
            />
          </View>
        </View>
      )}
      {note !== null && (
        <View style={styles.hint}>
          <Icon icon={Package} size={iconSize.small} color={colors.accent} />
          <Text style={styles.hintText}>{note}</Text>
        </View>
      )}
      {recipe !== null && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cuisiner"
          accessibilityState={{ disabled: busy }}
          disabled={busy}
          style={[styles.primary, busy && styles.off]}
          onPress={() => {
            onClose();
            router.push({
              pathname: '/recipes/[id]/cook',
              params: { id: recipe.id, servings: String(recipe.servings + slot.leftoverServings) },
            });
          }}
        >
          <Icon icon={ChefHat} size={iconSize.medium} color={colors.onPrimaryButton} />
          <Text style={styles.primaryText}>Cuisiner</Text>
        </Pressable>
      )}
      <View style={styles.actions}>
        {recipe !== null && (
          <SecondaryButton
            label="Ouvrir la recette"
            disabled={busy}
            onPress={() => {
              onClose();
              openRecipeScreen(recipe.id);
            }}
          />
        )}
        <SecondaryButton label="Changer" icon={Repeat} disabled={busy} onPress={onChange} />
        <SheetAction label="Vider" danger busy={busy} onPress={onClear} />
      </View>
    </View>
  );
}

/** The notebook to choose from: suggestions, a search and its filters, and the other choices. */
function ChooseRecipe({
  busy,
  onRecipe,
  onText,
  onLeftovers,
}: {
  busy: boolean;
  onRecipe: (recipe: RecipeSummary) => void;
  onText: () => void;
  onLeftovers: () => void;
}) {
  const [query, setQuery] = useState('');
  const search = useDebouncedSearch(query);
  const [chips, setChips] = useState<RecipeChips>(NO_RECIPE_CHIPS);
  const [choices, setChoices] = useState<Choices>({ stage: 'loading' });

  useEffect(() => {
    let current = true;
    const filters = recipeFiltersOf(search, chips);
    const read =
      Object.keys(filters).length === 0 ? suggestions() : recipesApi.listRecipes(filters);
    read.then(
      (recipes) => {
        if (current) setChoices({ stage: 'ready', recipes: recipes.slice(0, MAX_CHOICES) });
      },
      (failure: unknown) => {
        if (current) setChoices({ stage: 'failed', message: messageOf(failure) });
      },
    );
    return () => {
      current = false;
    };
  }, [search, chips]);

  function toggle(key: 'again' | 'favorites' | 'quick'): void {
    setChips((shown) => ({ ...shown, [key]: !shown[key] }));
  }

  return (
    <View style={styles.block}>
      <View style={styles.search}>
        <Icon icon={Search} size={iconSize.small} color={colors.textSecondary} />
        <TextInput
          accessibilityLabel="Chercher dans le carnet"
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Chercher dans le carnet…"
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
          label="À refaire"
          icon={RotateCcw}
          on={chips.again}
          onPress={() => {
            toggle('again');
          }}
        />
        <FilterChip
          label="Favoris"
          icon={Star}
          on={chips.favorites}
          onPress={() => {
            toggle('favorites');
          }}
        />
        <FilterChip
          label={`≤ ${String(QUICK_RECIPE_MINUTES)} min`}
          icon={Clock}
          on={chips.quick}
          onPress={() => {
            toggle('quick');
          }}
        />
      </ScrollView>
      <ScrollView style={styles.choices} keyboardShouldPersistTaps="handled">
        {choices.stage === 'loading' && <Text style={styles.metaText}>Chargement…</Text>}
        {choices.stage === 'failed' && <SheetError message={choices.message} />}
        {choices.stage === 'ready' && choices.recipes.length === 0 && (
          <Text style={styles.metaText}>Aucune recette ne correspond.</Text>
        )}
        {choices.stage === 'ready' &&
          choices.recipes.map((recipe) => (
            <RecipeChoice
              key={recipe.id}
              recipe={recipe}
              disabled={busy}
              onPress={() => {
                onRecipe(recipe);
              }}
            />
          ))}
      </ScrollView>
      <OptionButton label="Écrire un repas sans recette" icon={Pencil} onPress={onText} />
      <OptionButton label="Restes d’un autre repas" icon={Package} onPress={onLeftovers} />
    </View>
  );
}

/** A recipe to choose: its photo, its title, its time and « À refaire ». */
function RecipeChoice({
  recipe,
  disabled,
  onPress,
}: {
  recipe: RecipeSummary;
  disabled: boolean;
  onPress: () => void;
}) {
  const total = recipeTotalMinutes(recipe);
  return (
    <Pressable
      testID="meal-recipe-choice"
      accessibilityRole="button"
      accessibilityLabel={recipeSummaryLabel(recipe)}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={styles.choice}
      onPress={onPress}
    >
      <RecipePhoto id={recipe.id} hasPhoto={recipe.hasPhoto} size={40} iconSize={18} />
      <View style={styles.recipeText}>
        <Text numberOfLines={1} style={styles.choiceTitle}>
          {recipe.title}
        </Text>
        <View style={styles.meta}>
          {total !== null && <Text style={styles.metaText}>{minutesLabel(total)}</Text>}
          {recipe.again && <Text style={styles.again}>À refaire</Text>}
        </View>
      </View>
    </Pressable>
  );
}

/** A meal written without a recipe: « Resto », « Pizza maison ». */
function WriteMeal({
  initial,
  busy,
  onSave,
}: {
  initial: string;
  busy: boolean;
  onSave: (text: string) => void;
}) {
  const [text, setText] = useState(initial);
  const trimmed = text.trim();
  return (
    <View style={styles.block}>
      <TextInput
        accessibilityLabel="Le repas"
        style={sheetStyles.input}
        value={text}
        onChangeText={setText}
        placeholder="Resto, pizza maison…"
        placeholderTextColor={colors.textSecondary}
        maxLength={MAX_MEAL_TEXT_LENGTH}
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => {
          if (trimmed !== '') onSave(trimmed);
        }}
      />
      <View style={sheetStyles.choices}>
        <SheetAction
          label="Garder"
          busy={busy}
          disabled={trimmed === ''}
          onPress={() => {
            onSave(trimmed);
          }}
        />
      </View>
    </View>
  );
}

/**
 * The meals of the 3 days before (and the lunch, for a dinner) whose leftovers fill the slot. The
 * week before is read too when they may lie in it; the servings are those by default.
 */
function ChooseLeftovers({
  date,
  meal,
  slots,
  weekStart,
  busy,
  onChoose,
}: {
  date: string;
  meal: Meal;
  slots: readonly MealSlot[];
  weekStart: string;
  busy: boolean;
  onChoose: (origin: MealSlot, servings: number) => void;
}) {
  const reachesBack = addDays(date, -3) < weekStart;
  const [before, setBefore] = useState<readonly MealSlot[] | null>(reachesBack ? null : []);
  const [servings, setServings] = useState(DEFAULT_MEAL_SETTINGS.defaultServings);
  const [chosen, setChosen] = useState<MealSlot | null>(null);

  useEffect(() => {
    let current = true;
    mealsApi.getSettings().then(
      (settings) => {
        if (current) setServings(settings.defaultServings);
      },
      () => undefined,
    );
    if (reachesBack) {
      mealsApi.getWeek(addDays(weekStart, -7)).then(
        (week) => {
          if (current) setBefore(week.slots);
        },
        () => {
          // Without the week before, the meals of this week are still proposed.
          if (current) setBefore([]);
        },
      );
    }
    return () => {
      current = false;
    };
  }, [reachesBack, weekStart]);

  if (before === null) return <Text style={styles.metaText}>Chargement…</Text>;
  const candidates = leftoversCandidates([...before, ...slots], date, meal);
  return (
    <View style={styles.block}>
      <Text style={styles.servingsKey}>Restes de…</Text>
      {candidates.length === 0 && (
        <Text style={styles.metaText}>Aucun repas dans les 3 jours d’avant.</Text>
      )}
      {candidates.map((origin) => {
        const on = chosen?.id === origin.id;
        return (
          <Pressable
            key={origin.id}
            accessibilityRole="button"
            accessibilityLabel={leftoversChoiceLabel(origin)}
            accessibilityState={{ selected: on }}
            style={[styles.option, on && styles.optionOn]}
            onPress={() => {
              setChosen(origin);
            }}
          >
            <Text style={[styles.optionText, on && styles.optionTextOn]}>
              {leftoversChoiceLabel(origin)}
            </Text>
            {on && <Icon icon={Check} size={iconSize.small} color={colors.accent} />}
          </Pressable>
        );
      })}
      {chosen !== null && (
        <View style={styles.hint}>
          <Icon icon={Package} size={iconSize.small} color={colors.accent} />
          <Text style={styles.hintText}>{leftoversHint(chosen, servings)}</Text>
        </View>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Mettre les restes"
        accessibilityState={{ disabled: chosen === null || busy, busy }}
        disabled={chosen === null || busy}
        style={[styles.primary, (chosen === null || busy) && styles.off]}
        onPress={() => {
          if (chosen !== null) onChoose(chosen, servings);
        }}
      >
        <Text style={styles.primaryText}>Mettre les restes</Text>
      </Pressable>
    </View>
  );
}

/** − or + of the servings. */
function StepButton({
  label,
  icon,
  disabled,
  onPress,
}: {
  label: string;
  icon: typeof Plus;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.step, disabled && styles.off]}
      onPress={onPress}
    >
      <Icon icon={icon} size={iconSize.small} color={colors.text} />
    </Pressable>
  );
}

/** A choice of the empty slot, with its icon in violet. */
function OptionButton({
  label,
  icon,
  onPress,
}: {
  label: string;
  icon: typeof Plus;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.option}
      onPress={onPress}
    >
      <Icon icon={icon} size={iconSize.medium} color={colors.accent} />
      <Text style={styles.optionText}>{label}</Text>
    </Pressable>
  );
}

/** A bordered button of the sheet: « Ouvrir la recette », « Changer ». */
function SecondaryButton({
  label,
  icon,
  disabled = false,
  onPress,
}: {
  label: string;
  icon?: typeof Plus;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.secondary, disabled && styles.off]}
      onPress={onPress}
    >
      {icon !== undefined && <Icon icon={icon} size={iconSize.small} color={colors.text} />}
      <Text style={styles.secondaryText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  block: { gap: spacing[2] },
  recipe: { flexDirection: 'row', alignItems: 'center', gap: spacing[3] },
  recipeText: { flex: 1, minWidth: 0 },
  recipeTitle: {
    flexShrink: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  meta: { flexDirection: 'row', alignItems: 'center', gap: spacing[1], marginTop: 2 },
  metaText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  again: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  freeText: {
    color: colors.textStrong,
    fontFamily: fontFamily.regular,
    fontStyle: 'italic',
    fontSize: fontSize.body,
  },
  leftovers: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  servingsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  servingsKey: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  step: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  servingsValue: {
    minWidth: 64,
    textAlign: 'center',
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  hint: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing[2],
    padding: spacing[2],
    borderRadius: radii.control,
    backgroundColor: colors.accentDim,
  },
  hintText: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  primary: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    borderRadius: radii.card,
    backgroundColor: colors.primaryButton,
  },
  primaryText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2] },
  secondary: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[1],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  secondaryText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  off: { opacity: 0.4 },
  search: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.bubble,
  },
  searchInput: {
    flex: 1,
    minHeight: MIN_TOUCH,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  chips: { gap: 6 },
  choices: { maxHeight: 300 },
  choice: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingVertical: spacing[1],
  },
  choiceTitle: { color: colors.textStrong, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  option: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.control,
  },
  optionOn: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  optionText: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  optionTextOn: { color: colors.textStrong },
});
