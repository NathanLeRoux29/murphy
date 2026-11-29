import { createMessageRequestSchema } from '@murphy/shared';
import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

export interface ComposerProps {
  /** A reply is coming: the send button is a stop button. */
  replying: boolean;
  /** Sends the text; returns `false` when it was not sent (the text then stays). */
  onSend: (text: string) => boolean;
  onStop: () => void;
  /** Called with the text each time the user changes it. */
  onTextChange?: (text: string) => void;
}

/** About six lines: the field grows with the text up to this height, then scrolls. */
const MAX_INPUT_HEIGHT = 160;

/**
 * The input bar. Typing stays possible during a reply, to prepare the next message; sending
 * comes back with `done`. The text state lives here: typing renders only this bar.
 */
export const Composer = memo(function Composer({
  replying,
  onSend,
  onStop,
  onTextChange,
}: ComposerProps) {
  const [text, setText] = useState('');
  // Same rule as the server: 1 to 20 000 code points once trimmed.
  const canSend = createMessageRequestSchema.safeParse({ content: text }).success;

  return (
    <View style={styles.bar}>
      <TextInput
        accessibilityLabel="Message pour Murphy"
        style={styles.input}
        value={text}
        onChangeText={(value) => {
          setText(value);
          onTextChange?.(value);
        }}
        placeholder="Écris à Murphy…"
        placeholderTextColor={colors.textSecondary}
        multiline
      />
      {replying ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Arrêter la réponse"
          style={styles.button}
          onPress={onStop}
        >
          <Text style={styles.icon}>■</Text>
        </Pressable>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Envoyer"
          accessibilityState={{ disabled: !canSend }}
          disabled={!canSend}
          style={[styles.button, !canSend && styles.disabled]}
          onPress={() => {
            if (onSend(text)) setText('');
          }}
        >
          <Text style={styles.icon}>↑</Text>
        </Pressable>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing[2],
    marginHorizontal: spacing[3],
    marginTop: spacing[2],
    padding: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.composer,
    backgroundColor: colors.surface,
  },
  input: {
    flex: 1,
    minHeight: MIN_TOUCH,
    maxHeight: MAX_INPUT_HEIGHT,
    paddingHorizontal: spacing[2],
    paddingVertical: spacing[3],
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  button: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radii.control,
    backgroundColor: colors.primaryButton,
  },
  disabled: { opacity: 0.4 },
  icon: { color: colors.onPrimaryButton, fontFamily: fontFamily.bold, fontSize: fontSize.title },
});
