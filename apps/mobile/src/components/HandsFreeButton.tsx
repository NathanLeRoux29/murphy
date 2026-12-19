import { router } from 'expo-router';
import { Pressable, StyleSheet } from 'react-native';

import { speechReady, transcriptionReady, useVoiceStore } from '../state/voice';
import { colors, iconSize, MIN_TOUCH } from '../theme';
import { Icon } from './Icon';
import { microphoneAllowed } from '../voice/useVoiceRecorder';
import { AudioLines } from './icons';

/**
 * The hands-free icon of a header, next to the tools (#415): it asks for the microphone, then
 * opens the hands-free mode over the conversation `conversationId`, or over a new one
 * (« Nouvelle discussion »). Shown only when
 * the server can both hear and speak: without either service, the mode would not work.
 */
export function HandsFreeButton({ conversationId }: { conversationId?: string | undefined }) {
  const ready = useVoiceStore((state) => transcriptionReady(state) && speechReady(state));
  if (!ready) return null;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Mains libres"
      testID="hands-free-button"
      style={styles.button}
      onPress={() => {
        // The microphone is asked for here, before the screen: the system's window sends the app
        // to the background, which would pause the mode. Refused, the screen says so.
        void microphoneAllowed()
          .catch(() => false)
          .then(() => {
            router.push({
              pathname: '/hands-free',
              params: conversationId === undefined ? {} : { conversation: conversationId },
            });
          });
      }}
    >
      <Icon icon={AudioLines} size={iconSize.header} color={colors.textStrong} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
