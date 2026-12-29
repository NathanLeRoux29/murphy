import {
  MAX_RECIPE_NOTE_LENGTH,
  MAX_RECIPE_SERVINGS,
  MIN_RECIPE_SERVINGS,
  RECIPE_CATEGORY_LABELS,
  scaleQuantity,
  type Recipe,
  type RecipeMarks,
} from '@murphy/shared';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { recipesApi } from '../../api';
import { failureMessage, failureOf } from '../../api/errors';
import { BackButton } from '../../components/BackButton';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from '../../components/BottomSheet';
import { Icon } from '../../components/Icon';
import {
  Camera,
  ChefHat,
  Clock,
  Minus,
  Pencil,
  Plus,
  RotateCcw,
  Star,
  Timer,
  Trash2,
} from '../../components/icons';
import { rememberPhotoVersion, RecipePhoto, takeRatingAsk } from '../../components/RecipeParts';
import {
  RecipePhotoSheet,
  RecipeRateSheet,
  type RecipePhotoSource,
} from '../../components/RecipeSheets';
import { useSender } from '../../components/useSender';
import {
  ingredientQuantityLabel,
  recipeSourceLabel,
  recipeTimesLabel,
  servingsLabel,
  stepDurationLabel,
  RECIPE_NOT_FOUND,
} from '../../format/recipes';
import { uuidParam } from '../../navigation/params';
import { deletePhotoFile, readPhotoBytes } from '../../photos/files';
import { CAMERA_DENIED, PHOTO_UNPREPARED } from '../../photos/notices';
import { pickFromGallery, takePhoto } from '../../photos/picker';
import { preparePhoto } from '../../photos/prepare';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  radii,
  recipeColors,
  spacing,
} from '../../theme';

/** How the screen's read stands: redone each time the screen comes on focus. */
type Load =
  { stage: 'loading' } | { stage: 'failed'; message: string } | { stage: 'ready'; recipe: Recipe };

/** The message of a failure, in French: the server's own, or the app's. */
function messageOf(error: unknown): string {
  return failureMessage(failureOf(error));
}

/**
 * A recipe of the notebook (#586, mockup of the notebook, section 2): its photo or the book, its
 * title, its times and kind of dish, where it comes from, the stars and « À refaire » changed in
 * one touch, the ingredients recalculated for the servings chosen on the screen (the recipe kept
 * does not change), the steps and their durations, the note, « Modifier » and « Supprimer », with
 * a confirmation. The recipe is read again each time the screen comes on focus (back from the
 * form included). « Cuisiner », kept at the bottom, opens the cooking mode for the servings
 * chosen (#588); back from it after « Terminé », the screen proposes to rate the recipe.
 */
export default function RecipeScreen() {
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ id: string }>();
  const id = uuidParam(params.id);
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  /** The servings chosen on the screen; `null` until changed: the recipe's own. */
  const [chosen, setChosen] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<'note' | 'delete' | 'photo' | 'rate' | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [rateBusy, setRateBusy] = useState(false);
  const [rateError, setRateError] = useState<string | null>(null);
  // One small change at a time: a second touch while the first is on its way does nothing.
  const marking = useRef(false);

  /** Shows the recipe as the server answered it. */
  const show = useCallback((recipe: Recipe) => {
    rememberPhotoVersion(recipe.id, recipe.updatedAt);
    setLoad({ stage: 'ready', recipe });
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (id === undefined) {
        setLoad({ stage: 'failed', message: RECIPE_NOT_FOUND });
        return undefined;
      }
      let current = true;
      // De retour du mode cuisine après « Terminé » : la recette propose ses étoiles.
      if (takeRatingAsk(id)) {
        setRateError(null);
        setPanel('rate');
      }
      recipesApi.getRecipe(id).then(
        (recipe) => {
          if (current) show(recipe);
        },
        (failure: unknown) => {
          if (current) setLoad({ stage: 'failed', message: messageOf(failure) });
        },
      );
      return () => {
        current = false;
      };
    }, [id, show]),
  );

  if (load.stage !== 'ready') {
    return (
      <View testID="recipe-screen" style={styles.screen}>
        <Header top={insets.top} />
        {load.stage === 'loading' ? (
          <Text style={styles.hint}>Chargement…</Text>
        ) : (
          <Text accessibilityLiveRegion="polite" style={[styles.errorText, styles.padded]}>
            {load.message}
          </Text>
        )}
      </View>
    );
  }

  const recipe = load.recipe;
  const servings = chosen ?? recipe.servings;

  /** Sends a small change; the screen shows the answer, or says the failure. */
  async function mark(marks: RecipeMarks): Promise<void> {
    if (marking.current) return;
    marking.current = true;
    setError(null);
    try {
      show(await recipesApi.markRecipe(recipe.id, marks));
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      marking.current = false;
    }
  }

  async function changePhoto(source: RecipePhotoSource): Promise<void> {
    setPhotoError(null);
    let picked: Awaited<ReturnType<typeof takePhoto>>;
    try {
      picked = source === 'camera' ? await takePhoto() : await pickFromGallery(1);
    } catch {
      setPhotoError(PHOTO_UNPREPARED);
      return;
    }
    if (picked.kind === 'denied') {
      setPhotoError(CAMERA_DENIED);
      return;
    }
    const [uri] = picked.kind === 'picked' ? picked.uris : [];
    if (uri === undefined) return;
    setPhotoBusy(true);
    let prepared: string | undefined;
    try {
      let bytes: Uint8Array<ArrayBuffer>;
      try {
        prepared = (await preparePhoto(uri)).uri;
        bytes = await readPhotoBytes(prepared);
      } catch {
        setPhotoError(PHOTO_UNPREPARED);
        return;
      }
      show(await recipesApi.setRecipePhoto(recipe.id, bytes));
      setPanel(null);
    } catch (failure) {
      setPhotoError(messageOf(failure));
    } finally {
      if (prepared !== undefined) deletePhotoFile(prepared);
      setPhotoBusy(false);
    }
  }

  async function removePhoto(): Promise<void> {
    setPhotoError(null);
    setPhotoBusy(true);
    try {
      await recipesApi.removeRecipePhoto(recipe.id);
      setLoad({ stage: 'ready', recipe: { ...recipe, hasPhoto: false } });
      setPanel(null);
    } catch (failure) {
      setPhotoError(messageOf(failure));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function rate(rating: number): Promise<void> {
    setRateError(null);
    setRateBusy(true);
    try {
      show(await recipesApi.markRecipe(recipe.id, { rating }));
      setPanel(null);
    } catch (failure) {
      setRateError(messageOf(failure));
    } finally {
      setRateBusy(false);
    }
  }

  function cook(): void {
    router.push({
      pathname: '/recipes/[id]/cook',
      params: { id: recipe.id, servings: String(servings) },
    });
  }

  function openForm(): void {
    router.push({ pathname: '/recipes/edit', params: { id: recipe.id } });
  }

  const times = recipeTimesLabel(recipe.prepMinutes, recipe.cookMinutes);

  return (
    <View testID="recipe-screen" style={styles.screen}>
      <Header top={insets.top} onEdit={openForm} />
      <ScrollView
        testID="recipe-content"
        style={styles.body}
        contentContainerStyle={[styles.content, { paddingBottom: spacing[4] }]}
      >
        <View>
          <RecipePhoto
            id={recipe.id}
            hasPhoto={recipe.hasPhoto}
            version={recipe.updatedAt}
            iconSize={40}
            testID="recipe-photo"
          />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Ta photo"
            style={styles.photoButton}
            onPress={() => {
              setPhotoError(null);
              setPanel('photo');
            }}
          >
            <Icon icon={Camera} size={14} color={colors.textStrong} />
            <Text style={styles.photoButtonText}>Ta photo</Text>
          </Pressable>
        </View>
        <Text accessibilityRole="header" style={styles.title}>
          {recipe.title}
        </Text>
        <View style={styles.meta}>
          {times !== null && (
            <View style={styles.metaItem}>
              <Icon icon={Clock} size={15} color={colors.textSecondary} />
              <Text style={styles.metaText}>{times}</Text>
            </View>
          )}
          <Text style={styles.metaText}>{RECIPE_CATEGORY_LABELS[recipe.category]}</Text>
        </View>
        <Text style={styles.source}>{recipeSourceLabel(recipe.source, recipe.createdAt)}</Text>
        <View style={styles.rate}>
          <View accessibilityLabel="Tes étoiles" style={styles.stars}>
            {[1, 2, 3, 4, 5].map((star) => {
              const filled = recipe.rating !== null && star <= recipe.rating;
              return (
                <Pressable
                  key={star}
                  accessibilityRole="button"
                  accessibilityLabel={star === 1 ? '1 étoile' : `${String(star)} étoiles`}
                  accessibilityState={{ selected: recipe.rating === star }}
                  style={styles.star}
                  onPress={() => {
                    void mark({ rating: recipe.rating === star ? null : star });
                  }}
                >
                  <Icon
                    icon={Star}
                    size={22}
                    color={filled ? recipeColors.star : recipeColors.starEmpty}
                    fill={filled ? recipeColors.star : 'none'}
                  />
                </Pressable>
              );
            })}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="À refaire"
            accessibilityState={{ selected: recipe.again }}
            style={[styles.toggle, recipe.again && styles.toggleOn]}
            onPress={() => {
              void mark({ again: !recipe.again });
            }}
          >
            <Icon
              icon={RotateCcw}
              size={14}
              color={recipe.again ? colors.accent : colors.textSecondary}
            />
            <Text style={[styles.toggleText, recipe.again && styles.toggleTextOn]}>À refaire</Text>
          </Pressable>
        </View>
        {error !== null && (
          <Text testID="recipe-error" accessibilityLiveRegion="polite" style={styles.errorText}>
            {error}
          </Text>
        )}

        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Ingrédients</Text>
          <View style={styles.parts}>
            <StepButton
              label="Une part de moins"
              icon={Minus}
              disabled={servings <= MIN_RECIPE_SERVINGS}
              onPress={() => {
                setChosen(Math.max(MIN_RECIPE_SERVINGS, servings - 1));
              }}
            />
            <Text
              testID="recipe-servings"
              accessibilityLiveRegion="polite"
              style={styles.partsValue}
            >
              {servingsLabel(servings)}
            </Text>
            <StepButton
              label="Une part de plus"
              icon={Plus}
              disabled={servings >= MAX_RECIPE_SERVINGS}
              onPress={() => {
                setChosen(Math.min(MAX_RECIPE_SERVINGS, servings + 1));
              }}
            />
          </View>
        </View>
        <View style={styles.card}>
          {recipe.ingredients.map((ingredient, index) => {
            const quantity = scaleQuantity(
              ingredient.quantity,
              ingredient.unit,
              recipe.servings,
              servings,
            );
            const shown = ingredientQuantityLabel(quantity, ingredient.unit);
            // En violet ce qui se lit autrement que dans la recette, une fois arrondi.
            const changed = shown !== ingredientQuantityLabel(ingredient.quantity, ingredient.unit);
            return (
              <View
                // Les ingrédients n'ont pas d'identifiant : leur place les distingue.
                key={index}
                style={[styles.ingredient, index > 0 && styles.ingredientLine]}
              >
                <Text
                  testID="recipe-quantity"
                  style={[styles.quantity, changed && styles.quantityChanged]}
                >
                  {shown}
                </Text>
                <Text style={styles.ingredientName}>
                  {ingredient.name}
                  {ingredient.detail !== null && (
                    <Text style={styles.detail}>{` · ${ingredient.detail}`}</Text>
                  )}
                </Text>
              </View>
            );
          })}
        </View>

        <Text style={styles.sectionTitle}>Étapes</Text>
        <View style={styles.steps}>
          {recipe.steps.map((step, index) => (
            <View key={index} style={styles.step}>
              <View style={styles.stepNumber}>
                <Text style={styles.stepNumberText}>{String(index + 1)}</Text>
              </View>
              <View style={styles.stepBody}>
                <Text style={styles.stepText}>{step.text}</Text>
                {step.durationSeconds !== null && (
                  <View style={styles.duration}>
                    <Icon icon={Timer} size={13} color={colors.accent} />
                    <Text style={styles.durationText}>
                      {stepDurationLabel(step.durationSeconds)}
                    </Text>
                  </View>
                )}
              </View>
            </View>
          ))}
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            recipe.note === null ? 'Ajouter une remarque' : `Ta remarque : ${recipe.note}`
          }
          style={styles.note}
          onPress={() => {
            setPanel('note');
          }}
        >
          <Text style={styles.noteLabel}>Ta remarque</Text>
          <Text style={recipe.note === null ? styles.notePlaceholder : styles.noteText}>
            {recipe.note ?? 'Ajouter une remarque'}
          </Text>
        </Pressable>

        <Text style={styles.sectionTitle}>Gérer</Text>
        <View style={styles.manage}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Modifier"
            style={styles.manageButton}
            onPress={openForm}
          >
            <Icon icon={Pencil} size={iconSize.small} color={colors.textStrong} />
            <Text style={styles.manageText}>Modifier</Text>
          </Pressable>
          <Pressable
            testID="recipe-delete"
            accessibilityRole="button"
            accessibilityLabel="Supprimer"
            style={[styles.manageButton, styles.deleteButton]}
            onPress={() => {
              setPanel('delete');
            }}
          >
            <Icon icon={Trash2} size={iconSize.small} color={colors.danger} />
            <Text style={[styles.manageText, styles.deleteText]}>Supprimer</Text>
          </Pressable>
        </View>
      </ScrollView>
      <View style={[styles.footer, { paddingBottom: insets.bottom + spacing[3] }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Cuisiner"
          style={styles.cook}
          onPress={cook}
        >
          <Icon icon={ChefHat} size={20} color={colors.onPrimaryButton} />
          <Text style={styles.cookText}>Cuisiner</Text>
        </Pressable>
      </View>
      {panel === 'rate' && (
        <RecipeRateSheet
          rating={recipe.rating}
          busy={rateBusy}
          error={rateError}
          onRate={(rating) => {
            void rate(rating);
          }}
          onClose={() => {
            setPanel(null);
          }}
        />
      )}
      {panel === 'note' && (
        <NotePanel
          note={recipe.note}
          save={async (note) => {
            try {
              show(await recipesApi.markRecipe(recipe.id, { note }));
              return { ok: true };
            } catch (failure) {
              return { ok: false, message: messageOf(failure) };
            }
          }}
          onClose={() => {
            setPanel(null);
          }}
        />
      )}
      {panel === 'delete' && (
        <DeletePanel
          title={recipe.title}
          remove={async () => {
            try {
              await recipesApi.deleteRecipe(recipe.id);
            } catch (failure) {
              const reason = failureOf(failure);
              // Déjà supprimée ailleurs : autant la considérer partie, et revenir à la page.
              if (!(reason.kind === 'server' && reason.code === 'not_found')) {
                return { ok: false, message: failureMessage(reason) };
              }
            }
            setPanel(null);
            router.back();
            return { ok: true };
          }}
          onClose={() => {
            setPanel(null);
          }}
        />
      )}
      {panel === 'photo' && (
        <RecipePhotoSheet
          hasPhoto={recipe.hasPhoto}
          busy={photoBusy}
          error={photoError}
          onPick={(source) => {
            void changePhoto(source);
          }}
          onRemove={() => {
            void removePhoto();
          }}
          onClose={() => {
            setPanel(null);
          }}
        />
      )}
    </View>
  );
}

/** The header the screen draws: the way back, and the pencil once the recipe is read. */
function Header({ top, onEdit }: { top: number; onEdit?: () => void }) {
  return (
    <View style={[styles.header, { paddingTop: top + spacing[2] }]}>
      <BackButton
        label="Retour à la Cuisine"
        onPress={() => {
          router.back();
        }}
      />
      <View style={styles.headerSpace} />
      {onEdit !== undefined && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Modifier la recette"
          style={styles.headerButton}
          onPress={onEdit}
        >
          <Icon icon={Pencil} size={iconSize.header} color={colors.textStrong} />
        </Pressable>
      )}
    </View>
  );
}

/** A « − » or « + » of the servings. */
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
      hitSlop={4}
      style={[styles.stepButton, disabled && styles.off]}
      onPress={onPress}
    >
      <Icon icon={icon} size={18} color={colors.textStrong} />
    </Pressable>
  );
}

type Outcome = { ok: true } | { ok: false; message: string };

/** The note of the owner, written in a panel at the top of the screen, over the keyboard. */
function NotePanel({
  note,
  save,
  onClose,
}: {
  note: string | null;
  save: (note: string) => Promise<Outcome>;
  onClose: () => void;
}) {
  const [text, setText] = useState(note ?? '');
  const { busy, error, setError, send, close } = useSender<Outcome>(onClose);
  return (
    <BottomSheet testID="recipe-note-panel" title="Ta remarque" atTop onClose={close}>
      <TextInput
        testID="recipe-note-field"
        accessibilityLabel="Ta remarque"
        style={[sheetStyles.input, styles.noteField]}
        value={text}
        onChangeText={(value) => {
          setText(value);
          setError(null);
        }}
        multiline
        autoFocus
        editable={!busy}
        maxLength={MAX_RECIPE_NOTE_LENGTH}
        placeholder="Un peu moins de curry, une poignée d’épinards à la fin…"
        placeholderTextColor={colors.textSecondary}
      />
      <SheetError message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction label="Annuler" disabled={busy} onPress={close} />
        <SheetAction
          label="Enregistrer"
          busy={busy}
          onPress={() => {
            void send(async () => {
              const outcome = await save(text);
              if (outcome.ok) onClose();
              return outcome;
            });
          }}
        />
      </View>
    </BottomSheet>
  );
}

/** The confirmation of a deletion: it is final, the photo goes with the recipe. */
function DeletePanel({
  title,
  remove,
  onClose,
}: {
  title: string;
  remove: () => Promise<Outcome>;
  onClose: () => void;
}) {
  const { busy, error, send, close } = useSender<Outcome>(onClose);
  return (
    <BottomSheet testID="recipe-delete-panel" title="Supprimer la recette" onClose={close}>
      <Text style={sheetStyles.body}>
        {`Supprimer « ${title} » ? La recette et sa photo seront effacées.`}
      </Text>
      <SheetError message={error} />
      <View style={sheetStyles.choices}>
        <SheetAction label="Annuler" disabled={busy} onPress={close} />
        <SheetAction
          label="Supprimer"
          danger
          busy={busy}
          onPress={() => {
            void send(remove);
          }}
        />
      </View>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: spacing[1],
    paddingRight: spacing[1],
    paddingBottom: spacing[1],
  },
  headerSpace: { flex: 1 },
  headerButton: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    paddingHorizontal: spacing[4],
  },
  padded: { paddingHorizontal: spacing[4] },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  body: { flex: 1 },
  content: { paddingHorizontal: spacing[4], gap: spacing[3] },
  photoButton: {
    position: 'absolute',
    right: spacing[2],
    bottom: spacing[2],
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing[3],
    borderRadius: 999,
    backgroundColor: recipeColors.photoPill,
  },
  photoButtonText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  title: {
    color: colors.textStrong,
    fontFamily: fontFamily.extraBold,
    fontSize: fontSize.title,
  },
  meta: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing[3] },
  metaItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  metaText: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 14 },
  source: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  rate: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  stars: { flexDirection: 'row' },
  star: { minWidth: 36, minHeight: MIN_TOUCH, alignItems: 'center', justifyContent: 'center' },
  toggle: {
    marginLeft: 'auto',
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing[3],
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  toggleOn: { borderColor: colors.accentBorder, backgroundColor: colors.accentDim },
  toggleText: {
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  toggleTextOn: { color: colors.accent },
  section: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sectionTitle: {
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  parts: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  stepButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  off: { opacity: 0.4 },
  partsValue: {
    minWidth: 70,
    textAlign: 'center',
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: 14,
  },
  card: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
  },
  ingredient: {
    flexDirection: 'row',
    gap: 10,
    paddingVertical: 9,
    paddingHorizontal: spacing[3],
  },
  ingredientLine: { borderTopWidth: 1, borderTopColor: colors.border },
  quantity: {
    width: 80,
    textAlign: 'right',
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: 15,
  },
  quantityChanged: { color: colors.accent },
  ingredientName: { flex: 1, color: colors.text, fontFamily: fontFamily.regular, fontSize: 15 },
  detail: { color: colors.textSecondary },
  steps: { gap: spacing[2] },
  step: { flexDirection: 'row', gap: 10 },
  stepNumber: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: colors.userBubble,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepNumberText: {
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  stepBody: { flex: 1, gap: 2 },
  stepText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: 15, lineHeight: 22 },
  duration: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  durationText: {
    color: colors.accent,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  note: {
    minHeight: MIN_TOUCH,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.bubble,
    paddingVertical: 10,
    paddingHorizontal: spacing[3],
    backgroundColor: colors.surface,
  },
  noteLabel: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: 12,
    marginBottom: 2,
  },
  noteText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: 14 },
  notePlaceholder: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: 14 },
  noteField: { minHeight: 96, textAlignVertical: 'top', paddingVertical: spacing[2] },
  manage: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] },
  manageButton: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderStrong,
  },
  deleteButton: { borderWidth: 0 },
  manageText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  deleteText: { color: colors.danger },
  footer: {
    paddingHorizontal: spacing[4],
    paddingTop: spacing[2],
    backgroundColor: colors.background,
  },
  cook: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing[2],
    borderRadius: radii.card,
    backgroundColor: colors.primaryButton,
  },
  cookText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.extraBold,
    fontSize: 17,
  },
});
