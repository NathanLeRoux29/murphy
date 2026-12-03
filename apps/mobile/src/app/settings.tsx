import { MAX_MEMORY_FACTS } from '@murphy/shared';
import Constants from 'expo-constants';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { memoryApi } from '../api';
import { createApiClient } from '../api/client';
import { failureMessage, failureOf } from '../api/errors';
import { fetch } from '../api/fetch';
import { factsOutOf } from '../format/memory';
import { openMemory } from '../navigation/openMemory';
import { defaultServerUrl } from '../settings/defaultServerUrl';
import { useSettingsStore } from '../settings/store';
import { validateSettings } from '../settings/validation';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, spacing } from '../theme';

type Result = { ok: boolean; message: string } | null;

/**
 * Why another screen opened Réglages (`/settings?error=unauthorized`): the server refused the
 * access code. Shown like a test result, until the next edit.
 */
function initialResult(error: string | string[] | undefined): Result {
  return error === 'unauthorized'
    ? { ok: false, message: failureMessage({ kind: 'unauthorized' }) }
    : null;
}

const SAVE_FAILED_MESSAGE = "Impossible d'enregistrer les réglages sur ce téléphone.";

/**
 * How many facts the memory card holds, read each time Réglages come on screen (back from the
 * Mémoire screen included); `null` until read, and when it cannot be: the line then shows
 * « Mémoire » alone. Without saved settings, nothing is sent.
 */
function useMemoryCount(): number | null {
  const [count, setCount] = useState<number | null>(null);
  useFocusEffect(
    useCallback(() => {
      let current = true;
      memoryApi.listFacts().then(
        (facts) => {
          if (current) setCount(facts.length);
        },
        () => {
          // Réglages stay usable: the count is only left out.
        },
      );
      return () => {
        current = false;
      };
    }, []),
  );
  return count;
}

export default function SettingsScreen() {
  const { error } = useLocalSearchParams<{ error?: string }>();
  const saved = useSettingsStore((state) => state.settings);
  const save = useSettingsStore((state) => state.save);
  // Until complete settings are saved, the address written into the app at build time is offered.
  const [serverUrl, setServerUrl] = useState(() => saved?.serverUrl ?? defaultServerUrl());
  const [editingCode, setEditingCode] = useState(false);
  const [code, setCode] = useState('');
  const [testResult, setTestResult] = useState<Result>(() => initialResult(error));
  const [testing, setTesting] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const memoryCount = useMemoryCount();
  // Bumped on every edit: a test answer that arrives afterwards is stale and ignored.
  const attempt = useRef(0);
  // The saved code is never put back in a field: only "•••• enregistré" is shown, until "Modifier".
  const keptToken = editingCode ? undefined : saved?.accessToken;

  function draftSettings() {
    return validateSettings({
      serverUrl,
      accessToken: keptToken ?? code,
    });
  }

  function onEdit() {
    attempt.current += 1;
    setTestResult(null);
    setTesting(false);
    setSaveError(null);
  }

  async function testConnection() {
    const current = attempt.current;
    const draft = draftSettings();
    if (!draft.ok) {
      setTestResult({ ok: false, message: draft.message });
      return;
    }
    setTestResult(null);
    setTesting(true);
    const client = createApiClient({ getSettings: () => draft.value, fetch });
    let result: Result;
    try {
      const health = await client.health();
      result = { ok: true, message: `Murphy est en ligne · modèle ${health.model}` };
    } catch (error) {
      // ApiError carries no request detail; anything else is reported as unreachable.
      result = { ok: false, message: failureMessage(failureOf(error)) };
    }
    if (attempt.current === current) {
      setTestResult(result);
      setTesting(false);
    }
  }

  async function onSave() {
    const draft = draftSettings();
    if (!draft.ok) {
      setSaveError(draft.message);
      return;
    }
    // A press is a discrete event: React renders the disabled button before the next press.
    setSaving(true);
    try {
      await save(draft.value);
    } catch {
      // The storage error is dropped: it could describe the stored values.
      setSaving(false);
      setSaveError(SAVE_FAILED_MESSAGE);
      return;
    }
    // Leaving unmounts the screen: the typed code goes with it. The button stays disabled until then.
    // Back to the screen they were opened from (a conversation, « Nouvelle discussion »); at the
    // first launch nothing is under them, and the app opens.
    if (router.canDismiss()) router.dismiss();
    else router.dismissTo('/');
  }

  const version = Constants.expoConfig?.version ?? 'inconnue';

  return (
    <ScrollView
      testID="settings-screen"
      style={styles.screen}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <Text style={styles.label}>Adresse du serveur</Text>
      <TextInput
        accessibilityLabel="Adresse du serveur"
        style={styles.input}
        value={serverUrl}
        onChangeText={(value) => {
          setServerUrl(value);
          onEdit();
        }}
        placeholder="http://192.168.1.10:3000"
        placeholderTextColor={colors.textSecondary}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />

      <Text style={styles.label}>Code d&apos;accès</Text>
      {keptToken === undefined ? (
        <>
          <TextInput
            accessibilityLabel="Code d'accès"
            style={styles.input}
            value={code}
            onChangeText={(value) => {
              setCode(value);
              onEdit();
            }}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
          />
          {saved != null && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Annuler la modification du code d'accès"
              style={[styles.linkButton, styles.cancelButton]}
              onPress={() => {
                setEditingCode(false);
                setCode('');
                onEdit();
              }}
            >
              <Text style={styles.linkButtonText}>Annuler</Text>
            </Pressable>
          )}
        </>
      ) : (
        <View style={styles.savedCode}>
          <Text style={styles.savedCodeText}>•••• enregistré</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Modifier le code d'accès"
            style={styles.linkButton}
            onPress={() => {
              setEditingCode(true);
              onEdit();
            }}
          >
            <Text style={styles.linkButtonText}>Modifier</Text>
          </Pressable>
        </View>
      )}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Tester la connexion"
        accessibilityState={{ busy: testing, disabled: testing }}
        disabled={testing}
        style={[styles.button, styles.secondaryButton]}
        onPress={() => void testConnection()}
      >
        <Text style={styles.secondaryButtonText}>
          {testing ? 'Test en cours…' : 'Tester la connexion'}
        </Text>
      </Pressable>
      {testResult !== null && (
        <View
          testID="connection-result"
          accessibilityLiveRegion="polite"
          style={testResult.ok ? styles.success : undefined}
        >
          <Text style={testResult.ok ? styles.successText : styles.errorText}>
            {testResult.message}
          </Text>
        </View>
      )}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Enregistrer"
        accessibilityState={{ busy: saving, disabled: saving }}
        disabled={saving}
        style={[styles.button, styles.primaryButton]}
        onPress={() => void onSave()}
      >
        <Text style={styles.primaryButtonText}>Enregistrer</Text>
      </Pressable>
      {saveError !== null && (
        <Text testID="save-error" accessibilityLiveRegion="polite" style={styles.errorText}>
          {saveError}
        </Text>
      )}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Personnalité"
        style={styles.linkButton}
        onPress={() => {
          router.push('/personality');
        }}
      >
        <Text style={styles.linkButtonText}>Personnalité</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          memoryCount === null ? 'Mémoire' : `Mémoire, ${factsOutOf(memoryCount)}`
        }
        style={[styles.linkButton, styles.memoryRow]}
        onPress={openMemory}
      >
        <Text style={styles.linkButtonText}>Mémoire</Text>
        {memoryCount !== null && (
          <Text style={styles.memoryCount}>
            {`${String(memoryCount)} / ${String(MAX_MEMORY_FACTS)}`}
          </Text>
        )}
      </Pressable>

      <Text style={styles.version}>Version {version}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing[4], gap: spacing[3] },
  label: {
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
    marginTop: spacing[2],
  },
  input: {
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.body,
  },
  savedCode: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: spacing[3],
    borderWidth: 1,
    borderColor: colors.borderStrong,
    borderRadius: radii.control,
    backgroundColor: colors.surface,
  },
  savedCodeText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
  linkButton: {
    minHeight: MIN_TOUCH,
    minWidth: MIN_TOUCH,
    justifyContent: 'center',
    paddingHorizontal: spacing[3],
  },
  cancelButton: { alignSelf: 'flex-end' },
  memoryRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  memoryCount: {
    color: colors.textSecondary,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  linkButtonText: {
    color: colors.accent,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.body,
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
  success: {
    padding: spacing[3],
    borderRadius: radii.control,
    backgroundColor: colors.successBackground,
  },
  successText: { color: colors.success, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  errorText: { color: colors.danger, fontFamily: fontFamily.medium, fontSize: fontSize.body },
  version: {
    marginTop: spacing[6],
    textAlign: 'center',
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
});
