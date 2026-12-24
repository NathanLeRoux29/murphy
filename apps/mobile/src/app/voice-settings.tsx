import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { voiceApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { Icon } from '../components/Icon';
import { Play, Square } from '../components/icons';
import { useVoiceStore } from '../state/voice';
import {
  colors,
  fontFamily,
  fontSize,
  iconSize,
  MIN_TOUCH,
  radii,
  spacing,
  voiceColors,
} from '../theme';
import { useSpeechStore } from '../voice/speech';

/** What ▶ makes a voice say. */
const SAMPLE = 'Bonjour, je suis Murphy. C’est avec cette voix que je te lirai mes réponses.';

/** The voices the maquette describes; another voice the server offers shows by its name only. */
const DESCRIPTIONS: Readonly<Record<string, string>> = {
  serena: 'voix de femme',
  aiden: 'voix d’homme',
};

/** The height of a voice's line, as in the maquette. */
const OPTION_HEIGHT = 56;

/** The key of the reading of a voice's sample, in the voice of the app (`useSpeechStore`). */
function sampleKey(voice: string): string {
  return `essai-voix:${voice}`;
}

/** A model as the server names it, without its publisher (`Qwen/…`). */
function modelName(model: string | null): string {
  return model?.split('/').at(-1) ?? '';
}

/** A line of the state of a service: the green or red dot, and what it says. */
function ServiceState({ id, text, ready }: { id: string; text: string; ready: boolean }) {
  return (
    <View style={styles.state}>
      <View
        testID={`voice-state-${id}-dot`}
        style={[styles.dot, { backgroundColor: ready ? colors.success : colors.danger }]}
      />
      <Text style={styles.stateText}>{text}</Text>
    </View>
  );
}

/**
 * The screen « Voix » of the Réglages (#414, maquette « Voix », sections 5 and 6): the voice Murphy
 * speaks with, Serena or Aiden, stored on the server, each with ▶ to hear it; then the state of the
 * recognition and of the voice on this server, with the name of their models (the only place they
 * show). Without voice, only the state and what it means.
 */
export default function VoiceSettingsScreen() {
  const insets = useSafeAreaInsets();
  const status = useVoiceStore((state) => state.status);
  const reading = useSpeechStore((state) => state.reading);
  const speechNotice = useSpeechStore((state) => state.notice);
  const [chosen, setChosen] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const speechOn = status?.speech.ready === true;
  const focused = useIsFocused();

  // What the server can do now, not what it could a moment ago.
  useEffect(() => {
    void useVoiceStore.getState().refresh({ force: true });
  }, []);

  useEffect(() => {
    if (!speechOn) return undefined;
    let current = true;
    voiceApi.getVoice().then(
      (voice) => {
        if (current) setChosen(voice);
      },
      () => {
        // The voice by default, from the state of the services, stays shown.
      },
    );
    return () => {
      current = false;
    };
  }, [speechOn]);

  // Leaving the screen stops a sample under way.
  useEffect(() => {
    if (!focused) return undefined;
    return () => {
      const speech = useSpeechStore.getState();
      if (speech.reading?.startsWith(sampleKey('')) === true) speech.stop();
      speech.clearNotice();
    };
  }, [focused]);

  if (status === null) {
    return (
      <View testID="voice-settings-screen" style={[styles.screen, styles.content]}>
        <Text style={styles.small}>Chargement…</Text>
      </View>
    );
  }

  const selected = chosen ?? status.speech.voice;

  async function choose(voice: string) {
    if (saving || voice === selected) return;
    setError(null);
    setSaving(true);
    setChosen(voice);
    try {
      setChosen(await voiceApi.putVoice(voice));
    } catch (failure) {
      setChosen(selected);
      setError(`Réglage non enregistré. ${failureMessage(failureOf(failure))}`);
    } finally {
      setSaving(false);
    }
  }

  function trySample(voice: string) {
    const speech = useSpeechStore.getState();
    if (speech.reading === sampleKey(voice)) speech.stop();
    else speech.read(sampleKey(voice), SAMPLE, voice);
  }

  const { transcription, speech } = status;

  return (
    <ScrollView
      testID="voice-settings-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
    >
      {speechOn && (
        <>
          <Text style={styles.label}>Voix de Murphy</Text>
          {speech.voices.map((voice) => {
            const on = voice === selected;
            const description = DESCRIPTIONS[voice.toLocaleLowerCase('en')];
            const playing = reading === sampleKey(voice);
            return (
              <View key={voice} style={styles.optionLine}>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityLabel={
                    description === undefined ? voice : `${voice}, ${description}`
                  }
                  accessibilityState={{ checked: on, disabled: saving, busy: saving }}
                  disabled={saving}
                  style={[styles.option, on && styles.optionOn]}
                  onPress={() => void choose(voice)}
                >
                  <View style={[styles.radio, on && styles.radioOn]}>
                    {on && <View style={styles.radioDot} />}
                  </View>
                  <View style={styles.optionText}>
                    <Text style={styles.name}>{voice}</Text>
                    {description !== undefined && (
                      <Text style={styles.description}>{description}</Text>
                    )}
                  </View>
                </Pressable>
                {/* Over the right of the line, outside it: a screen reader reaches it on its own. */}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={playing ? 'Arrêter l’essai' : `Écouter ${voice}`}
                  style={styles.play}
                  onPress={() => {
                    trySample(voice);
                  }}
                >
                  <Icon
                    icon={playing ? Square : Play}
                    size={iconSize.small}
                    color={colors.accent}
                  />
                </Pressable>
              </View>
            );
          })}
          {[error, speechNotice].map(
            (notice) =>
              notice !== null && (
                <Text key={notice} accessibilityLiveRegion="polite" style={styles.error}>
                  {notice}
                </Text>
              ),
          )}
        </>
      )}
      <Text style={styles.label}>Sur ce serveur</Text>
      <ServiceState
        id="transcription"
        ready={transcription.ready}
        text={
          transcription.ready
            ? `Reconnaissance : prête · ${modelName(transcription.model)}`
            : 'Reconnaissance : indisponible'
        }
      />
      <ServiceState
        id="speech"
        ready={speech.ready}
        text={speech.ready ? `Voix : prête · ${modelName(speech.model)}` : 'Voix : indisponible'}
      />
      {speechOn && transcription.ready && (
        <Text style={[styles.small, styles.note]}>
          Ce que tu dis sert seulement à écrire ton message : le son n’est pas gardé.
        </Text>
      )}
      {!speechOn && transcription.ready && (
        <Text style={[styles.small, styles.note]}>
          Le serveur ne fait pas tourner de voix : tu peux dicter, mais Murphy ne lit pas ses
          réponses.
        </Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[2] },
  label: {
    marginTop: spacing[2],
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  optionLine: { justifyContent: 'center' },
  option: {
    minHeight: OPTION_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    paddingLeft: spacing[3],
    // Room for ▶, laid over the right of the line.
    paddingRight: MIN_TOUCH + spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.bubble,
    backgroundColor: colors.surface,
  },
  optionOn: { borderColor: colors.accent, backgroundColor: voiceColors.speakingBackground },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: colors.textSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { borderColor: colors.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  optionText: { flex: 1 },
  name: { color: colors.textStrong, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  description: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  play: {
    position: 'absolute',
    right: spacing[3],
    minWidth: MIN_TOUCH,
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
  },
  state: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  dot: { width: 8, height: 8, borderRadius: 4 },
  stateText: { flexShrink: 1, color: colors.text, fontFamily: fontFamily.regular, fontSize: 14 },
  small: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  note: { marginTop: spacing[2] },
  error: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
});
