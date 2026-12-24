import { DEFAULT_PERSONALITY, PERSONALITY_MAX_LENGTH, personalitySchema } from '@murphy/shared';
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { api } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { countedLength } from '../format/textLength';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

const SAVED_MESSAGE = 'Personnalité enregistrée.';

interface Result {
  ok: boolean;
  message: string;
}

type Load =
  { stage: 'loading' } | { stage: 'failed'; message: string } | { stage: 'ready'; stored: string };

/**
 * The owner's personality: the instructions Murphy follows in every conversation. Read once when
 * the screen opens; edited here, it applies from the next reply on, without a server restart.
 */
export default function PersonalityScreen() {
  const insets = useSafeAreaInsets();
  const [load, setLoad] = useState<Load>({ stage: 'loading' });
  const [text, setText] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  // Bumped on every load attempt: a GET answer that arrives after a retry is stale and ignored.
  const attempt = useRef(0);

  useEffect(() => {
    const current = ++attempt.current;
    api
      .getPersonality()
      .then((personality) => {
        if (attempt.current !== current) return;
        setLoad({ stage: 'ready', stored: personality.text });
        setText(personality.text);
      })
      .catch((error: unknown) => {
        if (attempt.current !== current) return;
        setLoad({ stage: 'failed', message: failureMessage(failureOf(error)) });
      });
  }, []);

  // Counted like the server's schema (`countedLength`).
  const length = countedLength(text);
  // The shared schema is the only rule: same trim, same bounds as the server accepts.
  const valid = personalitySchema.safeParse(text).success;
  const unchanged = load.stage === 'ready' && text === load.stored;

  async function save(value: string): Promise<boolean> {
    setConfirmingReset(false);
    setSaving(true);
    try {
      const saved = await api.putPersonality(value);
      setLoad({ stage: 'ready', stored: saved.text });
      setText(saved.text);
      setResult({ ok: true, message: SAVED_MESSAGE });
      return true;
    } catch (error) {
      // ApiError carries no request detail; anything else is reported as unreachable.
      setResult({ ok: false, message: failureMessage(failureOf(error)) });
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function onSave() {
    // A press is a discrete event: React renders the disabled button before the next press.
    if (!valid || saving) return;
    await save(text);
  }

  async function onReset() {
    // Like the deletion of a conversation: a first press asks, the second one does it.
    if (!confirmingReset) {
      setConfirmingReset(true);
      return;
    }
    setConfirmingReset(false);
    await save(DEFAULT_PERSONALITY);
  }

  return (
    <ScrollView
      testID="personality-screen"
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing[4] }]}
      keyboardShouldPersistTaps="handled"
    >
      {load.stage === 'loading' && <Text style={styles.hint}>Chargement…</Text>}
      {load.stage === 'failed' && (
        <Text accessibilityLiveRegion="polite" style={styles.errorText}>
          {load.message}
        </Text>
      )}
      {load.stage === 'ready' && (
        <>
          <Text style={styles.hint}>
            Ces instructions sont suivies dans toutes les discussions, à partir de la prochaine
            réponse.
          </Text>
          <TextInput
            accessibilityLabel="Texte de la personnalité"
            style={styles.input}
            value={text}
            onChangeText={(value) => {
              setText(value);
              setResult(null);
              setConfirmingReset(false);
            }}
            multiline
            editable={!saving}
            textAlignVertical="top"
          />
          <Text style={styles.counter}>
            {length <= PERSONALITY_MAX_LENGTH
              ? length === PERSONALITY_MAX_LENGTH - 1
                ? '1 caractère restant'
                : `${String(PERSONALITY_MAX_LENGTH - length)} caractères restants`
              : 'Texte trop long'}
          </Text>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Enregistrer"
            accessibilityState={{ busy: saving, disabled: !valid || unchanged || saving }}
            disabled={!valid || unchanged || saving}
            style={[styles.button, styles.primaryButton]}
            onPress={() => void onSave()}
          >
            <Text style={styles.primaryButtonText}>
              {saving ? 'Enregistrement…' : 'Enregistrer'}
            </Text>
          </Pressable>
          {result !== null && (
            <Text
              testID="save-result"
              accessibilityLiveRegion="polite"
              style={result.ok ? styles.successText : styles.errorText}
            >
              {result.message}
            </Text>
          )}

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirmingReset ? 'Confirmer la remise à zéro' : 'Remettre à zéro'}
            accessibilityState={{ busy: saving, disabled: saving }}
            disabled={saving}
            style={[styles.button, styles.secondaryButton]}
            onPress={() => void onReset()}
          >
            <Text style={styles.secondaryButtonText}>
              {confirmingReset ? 'Confirmer la remise à zéro' : 'Remettre à zéro'}
            </Text>
          </Pressable>
          <Text style={styles.hint}>
            Remettre à zéro enregistre le texte par défaut, celui de Murphy tout juste installé.
          </Text>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[3] },
  hint: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  input: {
    minHeight: 160,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  counter: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  button: {
    minHeight: MIN_TOUCH,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing[4],
    borderRadius: radii.control,
    marginTop: spacing[2],
  },
  secondaryButton: { borderWidth: 1, borderColor: colors.borderStrong },
  secondaryButtonText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
  },
  primaryButton: { backgroundColor: colors.primaryButton },
  primaryButtonText: {
    color: colors.onPrimaryButton,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.body,
  },
  successText: { color: colors.success, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
});
