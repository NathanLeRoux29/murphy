import {
  MAX_RECIPE_TITLE_LENGTH,
  parseIngredientLine,
  RECIPE_CATEGORIES,
  RECIPE_CATEGORY_LABELS,
  stepDuration,
  type Recipe,
} from '@murphy/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { Fragment, useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type KeyboardTypeOptions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { recipesApi } from '../../api';
import { failureMessage, failureOf } from '../../api/errors';
import { Icon } from '../../components/Icon';
import { X } from '../../components/icons';
import {
  EMPTY_RECIPE_FORM,
  formLines,
  parsedIngredientLabel,
  readRecipeForm,
  recipeFormOf,
  stepDurationLabel,
  type RecipeForm,
} from '../../format/recipes';
import { uuidParam } from '../../navigation/params';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../../theme';

/** Said when the address names no recipe, as the server says it of one gone. */
const NOT_FOUND = 'Recette introuvable.';

/** How the recipe to modify stands; a new one is ready at once. */
type Load = { stage: 'loading' } | { stage: 'failed'; message: string } | { stage: 'ready' };

/**
 * The form of a recipe (#586, mockup of the notebook, section 4, « À la main »): a new one from the
 * « + » of the Cuisine page, or the recipe of `?id=` to modify. Its title, servings, times and kind
 * of dish; the ingredients one a line, with the line « Compris : … » that shows how each is
 * understood, to correct it at once; the steps one a line, with the timers read in them.
 * « Garder » sends it, then opens the new recipe, or goes back to the one modified.
 */
export default function RecipeEditScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id?: string }>();
  const editing = params.id !== undefined;
  const id = uuidParam(params.id);
  const [load, setLoad] = useState<Load>(() => {
    if (!editing) return { stage: 'ready' };
    return id === undefined ? { stage: 'failed', message: NOT_FOUND } : { stage: 'loading' };
  });
  const [original, setOriginal] = useState<Recipe | null>(null);
  const [form, setForm] = useState<RecipeForm>(EMPTY_RECIPE_FORM);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // The recipe to modify is read once: a read on each focus would write over what is being typed.
  useEffect(() => {
    if (id === undefined) return undefined;
    let current = true;
    recipesApi.getRecipe(id).then(
      (recipe) => {
        if (!current) return;
        setOriginal(recipe);
        setForm(recipeFormOf(recipe));
        setLoad({ stage: 'ready' });
      },
      (failure: unknown) => {
        if (current) setLoad({ stage: 'failed', message: failureMessage(failureOf(failure)) });
      },
    );
    return () => {
      current = false;
    };
  }, [id]);

  function change(fields: Partial<RecipeForm>): void {
    setForm((shown) => ({ ...shown, ...fields }));
    setError(null);
  }

  async function save(): Promise<void> {
    if (saving) return;
    const read = readRecipeForm(form, original ?? undefined);
    if (!read.ok) {
      setError(read.message);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (original === null) {
        const created = await recipesApi.createRecipe(read.content);
        router.replace(`/recipes/${created.id}`);
      } else {
        await recipesApi.updateRecipe(original.id, read.content);
        router.back();
      }
    } catch (failure) {
      setError(failureMessage(failureOf(failure)));
      setSaving(false);
    }
  }

  const parsed = formLines(form.ingredients).map((line) =>
    parsedIngredientLabel(parseIngredientLine(line)),
  );
  const timers = formLines(form.steps).flatMap((line, index) => {
    const seconds = stepDuration(line);
    return seconds === null ? [] : [`étape ${String(index + 1)} · ${stepDurationLabel(seconds)}`];
  });

  return (
    <KeyboardAvoidingView testID="recipe-edit-screen" behavior="padding" style={styles.screen}>
      <View style={[styles.header, { paddingTop: insets.top + spacing[2] }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Fermer sans garder"
          style={styles.headerButton}
          onPress={() => {
            router.back();
          }}
        >
          <Icon icon={X} size={iconSize.header} color={colors.textStrong} />
        </Pressable>
        <Text accessibilityRole="header" numberOfLines={1} style={styles.title}>
          {editing ? 'Modifier la recette' : 'Nouvelle recette'}
        </Text>
        {load.stage === 'ready' && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Garder"
            accessibilityState={{ busy: saving, disabled: saving }}
            disabled={saving}
            style={styles.saveButton}
            onPress={() => {
              void save();
            }}
          >
            <Text style={[styles.saveText, saving && styles.off]}>Garder</Text>
          </Pressable>
        )}
      </View>
      {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
      {load.stage === 'failed' && (
        <Text accessibilityLiveRegion="polite" style={[styles.errorText, styles.padded]}>
          {load.message}
        </Text>
      )}
      {load.stage === 'ready' && (
        <ScrollView
          style={styles.body}
          contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[6] }]}
          keyboardShouldPersistTaps="handled"
        >
          {error !== null && (
            <Text
              testID="recipe-edit-error"
              accessibilityLiveRegion="polite"
              style={styles.errorText}
            >
              {error}
            </Text>
          )}
          <Field
            label="Titre"
            testID="recipe-edit-title"
            value={form.title}
            maxLength={MAX_RECIPE_TITLE_LENGTH}
            onChange={(title) => {
              change({ title });
            }}
          />
          <View style={styles.row}>
            <View style={styles.third}>
              <Field
                label="Parts"
                testID="recipe-edit-servings"
                value={form.servings}
                keyboardType="number-pad"
                maxLength={2}
                onChange={(servings) => {
                  change({ servings });
                }}
              />
            </View>
            <View style={styles.third}>
              <Field
                label="Préparation (min)"
                testID="recipe-edit-prep"
                value={form.prep}
                keyboardType="number-pad"
                maxLength={5}
                onChange={(prep) => {
                  change({ prep });
                }}
              />
            </View>
            <View style={styles.third}>
              <Field
                label="Cuisson (min)"
                testID="recipe-edit-cook"
                value={form.cook}
                keyboardType="number-pad"
                maxLength={5}
                onChange={(cook) => {
                  change({ cook });
                }}
              />
            </View>
          </View>
          <Text style={styles.label}>Type de plat</Text>
          <View style={styles.categories}>
            {RECIPE_CATEGORIES.map((category) => {
              const on = form.category === category;
              return (
                <Pressable
                  key={category}
                  accessibilityRole="button"
                  accessibilityLabel={RECIPE_CATEGORY_LABELS[category]}
                  accessibilityState={{ selected: on }}
                  // 36 px de haut comme la maquette ; la zone tactile atteint 44 px.
                  hitSlop={4}
                  style={[styles.chip, on && styles.chipOn]}
                  onPress={() => {
                    change({ category });
                  }}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>
                    {RECIPE_CATEGORY_LABELS[category]}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Field
            label="Ingrédients, un par ligne"
            testID="recipe-edit-ingredients"
            value={form.ingredients}
            multiline
            placeholder={'250 g de farine\n4 œufs\n50 cl de lait'}
            onChange={(ingredients) => {
              change({ ingredients });
            }}
          />
          {parsed.length > 0 && (
            <Text testID="recipe-edit-parsed" style={styles.parsed}>
              {'Compris : '}
              {parsed.map((label, index) => (
                // Une ligne peut revenir deux fois : sa place la distingue.
                <Fragment key={index}>
                  {index > 0 && ', '}
                  <Text style={styles.parsedItem}>{label}</Text>
                </Fragment>
              ))}
            </Text>
          )}
          <Field
            label="Étapes, une par ligne"
            testID="recipe-edit-steps"
            value={form.steps}
            multiline
            placeholder={'Mélanger la farine et les œufs.\nAjouter le lait petit à petit.'}
            onChange={(steps) => {
              change({ steps });
            }}
          />
          {timers.length > 0 && (
            <Text testID="recipe-edit-timers" style={styles.parsed}>
              {`Minuteurs : ${timers.join(', ')}`}
            </Text>
          )}
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

/** A field of the form, its label above it; the label is also what screen readers say. */
function Field({
  label,
  testID,
  value,
  onChange,
  multiline = false,
  keyboardType,
  maxLength,
  placeholder,
}: {
  label: string;
  testID: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  keyboardType?: KeyboardTypeOptions;
  maxLength?: number;
  placeholder?: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        style={[styles.input, multiline && styles.area]}
        value={value}
        onChangeText={onChange}
        multiline={multiline}
        {...(keyboardType !== undefined && { keyboardType })}
        {...(maxLength !== undefined && { maxLength })}
        {...(placeholder !== undefined && {
          placeholder,
          placeholderTextColor: colors.textSecondary,
        })}
      />
    </View>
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
  headerButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flex: 1,
    color: colors.textStrong,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.body,
  },
  saveButton: {
    minHeight: MIN_TOUCH,
    minWidth: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[2],
  },
  saveText: { color: colors.accent, fontFamily: fontFamily.bold, fontSize: fontSize.body },
  off: { opacity: 0.5 },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    paddingHorizontal: spacing[4],
  },
  padded: { paddingHorizontal: spacing[4] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  body: { flex: 1 },
  content: { paddingHorizontal: spacing[4], gap: spacing[2] },
  row: { flexDirection: 'row', gap: spacing[2] },
  third: { flex: 1 },
  field: { gap: spacing[1] },
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
    marginTop: 2,
  },
  input: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[3],
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: 15,
  },
  area: { minHeight: 96, textAlignVertical: 'top' },
  categories: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: 999,
  },
  chipOn: { backgroundColor: colors.accentDim, borderColor: colors.accentBorder },
  chipText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  chipTextOn: { color: colors.accent },
  parsed: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    paddingHorizontal: spacing[1],
  },
  parsedItem: { color: colors.text, fontFamily: fontFamily.semiBold },
});
