import { type CalendarStatusResponse } from '@murphy/shared';
import Constants from 'expo-constants';
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { briefingApi, calendarApi, memoryApi } from '../api';
import { createApiClient } from '../api/client';
import { failureMessage, failureOf } from '../api/errors';
import { fetch } from '../api/fetch';
import { CalendarPanel } from '../components/CalendarPanel';
import { CalendarRow } from '../components/CalendarRow';
import { useFocusRead } from '../components/useFocusRead';
import { factsOutOf, fillRatio } from '../format/memory';
import { formatClock } from '../format/training';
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
  // Both lines read the server each time Réglages come on screen (back from another screen
  // included); without saved settings, nothing is sent. The reads are stable closures: the hook
  // re-runs them only when the screen comes back on focus.
  const readMemory = useCallback(() => memoryApi.listFacts(), []);
  const readCalendar = useCallback(() => calendarApi.status(), []);
  const readBriefing = useCallback(() => briefingApi.getSettings(), []);
  const memoryCount = useFocusRead(readMemory)?.length ?? null;
  const calendarStatus = useFocusRead(readCalendar);
  const briefing = useFocusRead(readBriefing);
  // L'heure du briefing, ou « Désactivé » ; rien tant que les réglages n'ont pas été lus.
  const briefingState =
    briefing === null ? null : briefing.enabled ? formatClock(briefing.time) : 'Désactivé';
  // The detail panel keeps the exact status it was opened on: any new read (coming back on the
  // screen included) replaces it and closes the panel, so it never reopens alone, and a state
  // that cannot be shown any more (`null`) closes it too.
  const [detailStatus, setDetailStatus] = useState<CalendarStatusResponse | null>(null);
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
      // An older server gives no version: the model name alone.
      const server = health.version === undefined ? '' : ` · serveur ${health.version}`;
      result = { ok: true, message: `Murphy est en ligne · modèle ${health.model}${server}` };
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
        {memoryCount !== null && <Text style={styles.memoryCount}>{fillRatio(memoryCount)}</Text>}
      </Pressable>

      {/* The connection is made on the PC: the app only shows it and opens its detail. */}
      <CalendarRow
        status={calendarStatus}
        onPress={
          calendarStatus === null
            ? undefined
            : () => {
                setDetailStatus(calendarStatus);
              }
        }
      />
      {calendarStatus?.state === 'expired' && (
        <Text testID="calendar-note" style={[styles.calendarNote, styles.calendarNoteWarning]}>
          Reconnecte l’agenda depuis le PC : le guide d’installation explique comment. D’ici là,
          Murphy ne peut plus lire ni écrire dans ton agenda.
        </Text>
      )}
      {calendarStatus?.state === 'disconnected' && (
        <Text testID="calendar-note" style={[styles.calendarNote, styles.calendarNoteOff]}>
          La connexion se fait une fois, depuis le PC, avec le guide d’installation.
        </Text>
      )}

      {/* Le briefing du matin (#385) : son heure, ou « Désactivé » ; la ligne ouvre son écran. */}
      <Pressable
        testID="briefing-row"
        accessibilityRole="button"
        accessibilityLabel={
          briefingState === null
            ? 'Briefing du matin'
            : `Briefing du matin, ${briefingState.toLocaleLowerCase('fr')}`
        }
        style={[styles.linkButton, styles.memoryRow]}
        onPress={() => {
          router.push('/briefing-settings');
        }}
      >
        <Text style={styles.linkButtonText}>Briefing du matin</Text>
        {briefingState !== null && <Text style={styles.memoryCount}>{briefingState}</Text>}
      </Pressable>

      <Pressable
        testID="voice-row"
        accessibilityRole="button"
        accessibilityLabel="Voix"
        style={styles.linkButton}
        onPress={() => {
          router.push('/voice-settings');
        }}
      >
        <Text style={styles.linkButtonText}>Voix</Text>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Crédits"
        style={styles.linkButton}
        onPress={() => {
          router.push('/credits');
        }}
      >
        <Text style={styles.linkButtonText}>Crédits</Text>
      </Pressable>

      <Text style={styles.version}>Version {version}</Text>
      {detailStatus !== null && detailStatus === calendarStatus && (
        <CalendarPanel
          status={calendarStatus}
          onClose={() => {
            setDetailStatus(null);
          }}
        />
      )}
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
  calendarNote: {
    padding: spacing[3],
    borderRadius: radii.control,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  calendarNoteWarning: { backgroundColor: colors.warningBackground, color: colors.warning },
  calendarNoteOff: { backgroundColor: colors.userBubble, color: colors.text },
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
