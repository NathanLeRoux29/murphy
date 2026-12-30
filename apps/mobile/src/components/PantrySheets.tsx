import DateTimePicker from '@react-native-community/datetimepicker';
import {
  guessPlace,
  MAX_PANTRY_NAME_LENGTH,
  MAX_RECIPE_QUANTITY,
  MAX_RECIPE_UNIT_LENGTH,
  PANTRY_PLACE_LABELS,
  PANTRY_PLACES,
  type PantryItem,
  type PantryPlace,
  type PantryUpdateRequest,
} from '@murphy/shared';
import type { LucideIcon } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { pantryApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import {
  pantryDueChoices,
  pantryQuantityLabel,
  parsePantryQuantity,
  steppedQuantity,
} from '../format/pantry';
import { shortWeekdayMonthDate } from '../format/training';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { BottomSheet, SheetAction, SheetError, sheetStyles } from './BottomSheet';
import { FilterChip } from './FilterChip';
import { Icon } from './Icon';
import {
  Archive,
  CalendarDays,
  Check,
  Minus,
  Pencil,
  Plus,
  Refrigerator,
  ShoppingCart,
  Snowflake,
} from './icons';

/** The icon of each place: the fridge, the snowflake, the box (mockup, part 1). */
export const PANTRY_PLACE_ICONS: Readonly<Record<PantryPlace, LucideIcon>> = {
  fridge: Refrigerator,
  freezer: Snowflake,
  pantry: Archive,
};

function messageOf(error: unknown): string {
  return failureMessage(failureOf(error));
}

/** A day of the phone's calendar as the stock writes it: `YYYY-MM-DD`. */
function dayOf(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The phone's calendar opened on `day`, or on today without one. */
function pickerValue(day: string | null): Date {
  if (day === null) return new Date();
  const [year = 1970, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 12, 0, 0, 0);
}

/** The three places as chips, the one of the product lit. */
function PlaceChips({
  place,
  disabled,
  onChange,
}: {
  place: PantryPlace;
  disabled: boolean;
  onChange: (place: PantryPlace) => void;
}) {
  return (
    <View style={styles.chips}>
      {PANTRY_PLACES.map((one) => (
        <FilterChip
          key={one}
          label={PANTRY_PLACE_LABELS[one]}
          icon={PANTRY_PLACE_ICONS[one]}
          on={place === one}
          onPress={() => {
            if (!disabled && one !== place) onChange(one);
          }}
        />
      ))}
    </View>
  );
}

/** The phone's calendar, while it is open: the day chosen, or nothing when it is dismissed. */
function DatePicker({
  day,
  onPick,
  onDismiss,
}: {
  day: string | null;
  onPick: (day: string) => void;
  onDismiss: () => void;
}) {
  return (
    <DateTimePicker
      testID="pantry-date-picker"
      value={pickerValue(day)}
      mode="date"
      onValueChange={(_event, date) => {
        onPick(dayOf(date));
      }}
      onDismiss={onDismiss}
    />
  );
}

/** A label of a part of a sheet: « Quantité », « Endroit », « À consommer avant ». */
function PartLabel({ children }: { children: string }) {
  return <Text style={styles.partLabel}>{children}</Text>;
}

export interface PantryItemSheetProps {
  item: PantryItem;
  /** The product changed, or left the stock: the tab is read again. */
  onChanged: () => void;
  onClose: () => void;
}

/**
 * The sheet of a product (#619, mockup part 1, « Un produit »): its quantity (− / +; − at the
 * last one finishes it), its place, its date (none, or the phone's calendar, opened on the date), « Fini »,
 * « Fini, à racheter » (back to the list « Courses ») and « Retirer du placard ». Each change is
 * saved at once; the name is corrected with « Corriger le nom ».
 */
export function PantryItemSheet({ item, onChanged, onClose }: PantryItemSheetProps) {
  const [shown, setShown] = useState(item);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [picking, setPicking] = useState(false);

  async function run(job: () => Promise<PantryItem | null>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const changed = await job();
      setBusy(false);
      onChanged();
      if (changed === null) {
        onClose();
        return;
      }
      setShown(changed);
      setRenaming(false);
    } catch (failure) {
      setBusy(false);
      setError(messageOf(failure));
    }
  }

  function change(body: PantryUpdateRequest): void {
    void run(() => pantryApi.update(shown.id, body));
  }

  function finish(restock: boolean): void {
    void run(async () => {
      await pantryApi.finish(shown.id, restock);
      return null;
    });
  }

  function step(by: number): void {
    const next = steppedQuantity(shown.quantity, by);
    if (next === 0) {
      finish(false);
      return;
    }
    change({ quantity: next });
  }

  const quantity = pantryQuantityLabel(shown);
  return (
    <BottomSheet testID="pantry-item-sheet" title={shown.name} atTop={renaming} onClose={onClose}>
      <ScrollView contentContainerStyle={styles.block} keyboardShouldPersistTaps="handled">
        {renaming ? (
          <RenameField
            initial={shown.name}
            busy={busy}
            onSave={(name) => {
              change({ name });
            }}
            onCancel={() => {
              setRenaming(false);
            }}
          />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Corriger le nom"
            hitSlop={4}
            style={styles.rename}
            onPress={() => {
              setError(null);
              setRenaming(true);
            }}
          >
            <Icon icon={Pencil} size={14} color={colors.accent} />
            <Text style={styles.renameText}>Corriger le nom</Text>
          </Pressable>
        )}
        <View style={styles.quantityRow}>
          <PartLabel>Quantité</PartLabel>
          <View style={styles.stepper}>
            <StepButton
              label="Un de moins"
              icon={Minus}
              disabled={busy || shown.quantity === null}
              onPress={() => {
                step(-1);
              }}
            />
            <Text testID="pantry-quantity" style={styles.quantity}>
              {quantity === '' ? 'Aucune' : quantity}
            </Text>
            <StepButton
              label="Un de plus"
              icon={Plus}
              disabled={busy || (shown.quantity ?? 0) + 1 > MAX_RECIPE_QUANTITY}
              onPress={() => {
                step(1);
              }}
            />
          </View>
        </View>
        <PartLabel>Endroit</PartLabel>
        <PlaceChips
          place={shown.place}
          disabled={busy}
          onChange={(place) => {
            change({ place });
          }}
        />
        <PartLabel>À consommer avant</PartLabel>
        <View style={styles.chips}>
          <FilterChip
            label="Aucune"
            on={shown.expiresOn === null}
            onPress={() => {
              if (!busy && shown.expiresOn !== null) change({ expiresOn: null });
            }}
          />
          {shown.expiresOn !== null && (
            <FilterChip
              label={shortWeekdayMonthDate(shown.expiresOn)}
              on
              onPress={() => {
                if (!busy) setPicking(true);
              }}
            />
          )}
          <FilterChip
            label="Choisir"
            accessibilityLabel="Choisir une date"
            icon={CalendarDays}
            on={false}
            onPress={() => {
              if (!busy) setPicking(true);
            }}
          />
        </View>
        <View style={styles.actions}>
          <OutlinedButton
            label="Fini"
            icon={Check}
            disabled={busy}
            onPress={() => {
              finish(false);
            }}
          />
          <OutlinedButton
            label="Fini, à racheter"
            icon={ShoppingCart}
            disabled={busy}
            onPress={() => {
              finish(true);
            }}
          />
        </View>
        <View style={styles.left}>
          <SheetAction
            label="Retirer du placard"
            danger
            busy={busy}
            onPress={() => {
              void run(async () => {
                await pantryApi.remove(shown.id);
                return null;
              });
            }}
          />
        </View>
        <SheetError message={error} testID="pantry-item-error" />
      </ScrollView>
      {picking && (
        <DatePicker
          day={shown.expiresOn}
          onPick={(day) => {
            setPicking(false);
            if (day !== shown.expiresOn) change({ expiresOn: day });
          }}
          onDismiss={() => {
            setPicking(false);
          }}
        />
      )}
    </BottomSheet>
  );
}

/** The field that corrects the name of a product. */
function RenameField({
  initial,
  busy,
  onSave,
  onCancel,
}: {
  initial: string;
  busy: boolean;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial);
  const trimmed = name.trim();
  const unchanged = trimmed === '' || trimmed === initial;
  return (
    <View style={styles.block}>
      <TextInput
        accessibilityLabel="Nom du produit"
        style={sheetStyles.input}
        value={name}
        onChangeText={setName}
        maxLength={MAX_PANTRY_NAME_LENGTH}
        autoFocus
        returnKeyType="done"
        onSubmitEditing={() => {
          if (!unchanged) onSave(trimmed);
        }}
      />
      <View style={sheetStyles.choices}>
        <SheetAction label="Annuler" onPress={onCancel} />
        <SheetAction
          label="Garder"
          busy={busy}
          disabled={unchanged}
          onPress={() => {
            onSave(trimmed);
          }}
        />
      </View>
    </View>
  );
}

export interface PantryAddSheetProps {
  /** The phone's day: the dates proposed start from it. */
  today: string;
  /** The product was added: the tab is read again. */
  onAdded: () => void;
  onClose: () => void;
}

/**
 * « Ajouter au placard » (#619, mockup part 1): the name, alone required; a quantity and its unit;
 * the place, guessed from the name as it is typed (`guessPlace`) until one is chosen; a date —
 * none, tomorrow, in 3 days, in a week, or the phone's calendar.
 */
export function PantryAddSheet({ today, onAdded, onClose }: PantryAddSheetProps) {
  const [name, setName] = useState('');
  const [quantityText, setQuantityText] = useState('');
  const [unitText, setUnitText] = useState('');
  const [chosenPlace, setChosenPlace] = useState<PantryPlace | null>(null);
  const [expiresOn, setExpiresOn] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmed = name.trim();
  const place = chosenPlace ?? guessPlace(trimmed);
  const quantity = parsePantryQuantity(quantityText);
  const unit = unitText.trim() === '' ? null : unitText.trim();
  const hint =
    quantity === undefined
      ? 'La quantité est un nombre, comme 2 ou 1,5.'
      : unit !== null && quantity === null
        ? 'Une unité va avec une quantité.'
        : null;
  const ready = trimmed !== '' && hint === null && !busy;
  const presets = pantryDueChoices(today);
  const custom = expiresOn !== null && !presets.some((preset) => preset.day === expiresOn);

  async function add(): Promise<void> {
    if (!ready || quantity === undefined) return;
    setBusy(true);
    setError(null);
    try {
      await pantryApi.add({
        name: trimmed,
        quantity,
        unit: quantity === null ? null : unit,
        place,
        expiresOn,
      });
      setBusy(false);
      onAdded();
      onClose();
    } catch (failure) {
      setBusy(false);
      setError(messageOf(failure));
    }
  }

  return (
    <BottomSheet testID="pantry-add-sheet" title="Ajouter au placard" atTop onClose={onClose}>
      <ScrollView contentContainerStyle={styles.block} keyboardShouldPersistTaps="handled">
        <TextInput
          testID="pantry-add-name"
          accessibilityLabel="Nom du produit"
          style={sheetStyles.input}
          value={name}
          onChangeText={setName}
          placeholder="Lait, œufs, riz…"
          placeholderTextColor={colors.textSecondary}
          maxLength={MAX_PANTRY_NAME_LENGTH}
          autoFocus
          returnKeyType="next"
        />
        <View style={styles.two}>
          <View style={styles.half}>
            <PartLabel>Quantité</PartLabel>
            <TextInput
              testID="pantry-add-quantity"
              accessibilityLabel="Quantité"
              style={sheetStyles.input}
              value={quantityText}
              onChangeText={setQuantityText}
              keyboardType="decimal-pad"
              maxLength={12}
            />
          </View>
          <View style={styles.half}>
            <PartLabel>Unité</PartLabel>
            <TextInput
              testID="pantry-add-unit"
              accessibilityLabel="Unité"
              style={sheetStyles.input}
              value={unitText}
              onChangeText={setUnitText}
              autoCapitalize="none"
              maxLength={MAX_RECIPE_UNIT_LENGTH}
            />
          </View>
        </View>
        {hint !== null && <Text style={styles.hint}>{hint}</Text>}
        <PartLabel>Endroit</PartLabel>
        <PlaceChips place={place} disabled={busy} onChange={setChosenPlace} />
        <PartLabel>À consommer avant</PartLabel>
        <View style={styles.chips}>
          <FilterChip
            label="Aucune"
            on={expiresOn === null}
            onPress={() => {
              setExpiresOn(null);
            }}
          />
          {presets.map((preset) => (
            <FilterChip
              key={preset.label}
              label={preset.label}
              on={expiresOn === preset.day}
              onPress={() => {
                setExpiresOn(preset.day);
              }}
            />
          ))}
          {expiresOn !== null && custom && (
            <FilterChip
              label={shortWeekdayMonthDate(expiresOn)}
              on
              onPress={() => {
                setPicking(true);
              }}
            />
          )}
          <FilterChip
            label="Choisir"
            accessibilityLabel="Choisir une date"
            icon={CalendarDays}
            on={false}
            onPress={() => {
              setPicking(true);
            }}
          />
        </View>
        <Pressable
          testID="pantry-add-submit"
          accessibilityRole="button"
          accessibilityLabel="Ajouter"
          accessibilityState={{ disabled: !ready, busy }}
          disabled={!ready}
          style={[styles.primary, !ready && styles.off]}
          onPress={() => {
            void add();
          }}
        >
          <Text style={styles.primaryText}>Ajouter</Text>
        </Pressable>
        <SheetError message={error} testID="pantry-add-error" />
      </ScrollView>
      {picking && (
        <DatePicker
          day={expiresOn}
          onPick={(day) => {
            setPicking(false);
            setExpiresOn(day);
          }}
          onDismiss={() => {
            setPicking(false);
          }}
        />
      )}
    </BottomSheet>
  );
}

/** − or + of the quantity. */
function StepButton({
  label,
  icon,
  disabled,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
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

/** A bordered button of the sheet: « Fini », « Fini, à racheter ». */
function OutlinedButton({
  label,
  icon,
  disabled,
  onPress,
}: {
  label: string;
  icon: LucideIcon;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      style={[styles.outlined, disabled && styles.off]}
      onPress={onPress}
    >
      <Icon icon={icon} size={iconSize.small} color={colors.text} />
      <Text style={styles.outlinedText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  block: { gap: spacing[2] },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  partLabel: {
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  rename: { flexDirection: 'row', alignItems: 'center', gap: spacing[1], alignSelf: 'flex-start' },
  renameText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  quantityRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: spacing[1] },
  step: {
    width: MIN_TOUCH,
    height: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  quantity: {
    minWidth: 70,
    textAlign: 'center',
    color: colors.textStrong,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2], paddingTop: spacing[1] },
  left: { alignItems: 'flex-start' },
  outlined: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
  },
  outlinedText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  off: { opacity: 0.4 },
  two: { flexDirection: 'row', gap: spacing[2] },
  half: { flex: 1, gap: spacing[1] },
  hint: { color: colors.warning, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  primary: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
    backgroundColor: colors.primaryButton,
    marginTop: spacing[1],
  },
  primaryText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
});
