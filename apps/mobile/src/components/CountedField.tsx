import type { ComponentRef, Ref } from 'react';
import { StyleSheet, Text, TextInput } from 'react-native';

import { countedLength } from '../format/textLength';
import { colors, fontFamily, fontSize, spacing } from '../theme';
import { sheetStyles } from './BottomSheet';

export interface CountedFieldProps {
  testID: string;
  counterTestID?: string;
  label: string;
  value: string;
  /** The longest text the server takes, in characters counted like it (`countedLength`). */
  max: number;
  placeholder?: string;
  editable: boolean;
  /** « Suivant » keeps the keyboard open for the next field; « OK » closes it. */
  returnKeyType: 'next' | 'done';
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** Whether the field takes the focus as the panel opens: the first field of a panel only. */
  autoFocus?: boolean;
  ref?: Ref<ComponentRef<typeof TextInput>>;
}

/**
 * A line of text in a panel, focused as it opens (unless `autoFocus` is `false`), with its label
 * above and its counter under it, turned red past `max`. The memory panels and the panel
 * « Modifier » of an issue use it.
 */
export function CountedField({
  testID,
  counterTestID,
  label,
  value,
  max,
  placeholder,
  editable,
  returnKeyType,
  onChange,
  onSubmit,
  autoFocus = true,
  ref,
}: CountedFieldProps) {
  const length = countedLength(value);
  return (
    <>
      <Text style={styles.label}>{label}</Text>
      {/* The label above carries the same words: the end-to-end flows find the field by its id. */}
      <TextInput
        ref={ref}
        testID={testID}
        accessibilityLabel={label}
        style={sheetStyles.input}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        {...(returnKeyType === 'next' && { submitBehavior: 'submit' as const })}
        editable={editable}
        autoFocus={autoFocus}
        returnKeyType={returnKeyType}
        placeholder={placeholder}
        placeholderTextColor={colors.textSecondary}
      />
      <Text
        testID={counterTestID}
        accessibilityLabel={`${String(length)} caractères sur ${String(max)}`}
        style={[styles.counter, length > max && styles.counterOver]}
      >{`${String(length)} / ${String(max)}`}</Text>
    </>
  );
}

const styles = StyleSheet.create({
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  counter: {
    alignSelf: 'flex-end',
    marginTop: -spacing[1],
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  counterOver: { color: colors.danger },
});
