import type { TrainingPain, TrainingPainLog, TrainingProfile as Profile } from '@murphy/shared';
import { useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';

import { trainingApi } from '../api';
import { failureMessage, failureOf } from '../api/errors';
import { isOffline, readTraining } from '../training/offline';
import { weekCopy } from '../training/weekCopy';
import {
  availabilityLabel,
  equipmentLabel,
  painDetails,
  painReadings,
  painTone,
  relativeDay,
} from '../format/training';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing, trainingColors } from '../theme';
import { LineChart } from './LineChart';
import { TrainingPainPanel, type NewPain } from './TrainingPainPanel';
import { SectionHeader, TabFailure, trainingStyles } from './TrainingParts';
import { useFocusLoad } from './useFocusLoad';
import { RefreshFailed } from './RefreshFailed';
import type { SendOutcome } from './useSender';

/** The profile as the page read it: `ok: false` when it could not be read. */
export type ProfileRead = { ok: true; profile: Profile | null } | { ok: false };

/** A pain followed, with its logs, the oldest first; `null` when they could not be read. */
interface FollowedPain {
  pain: TrainingPain;
  logs: TrainingPainLog[] | null;
}

/**
 * The pains followed (the active ones; a resolved one is no longer followed) and their logs. A
 * history that cannot be read leaves its pain without a level nor a curve, the pain kept. Out of
 * reach (#463), the pains kept with the copy of the week, without their logs; without them, the
 * failure stays.
 */
async function readPains(): Promise<FollowedPain[]> {
  let read: TrainingPain[];
  try {
    read = await readTraining((api) => api.getPains());
  } catch (error) {
    const kept = isOffline(error) ? (await weekCopy.read())?.pains : null;
    if (kept == null) throw error;
    return kept.filter((pain) => pain.status === 'active').map((pain) => ({ pain, logs: null }));
  }
  const pains = read.filter((pain) => pain.status === 'active');
  return Promise.all(
    pains.map(async (pain) => {
      const logs = await trainingApi
        .getPainHistory(pain.id)
        .then((history) => history.logs)
        .catch(() => null);
      return { pain, logs };
    }),
  );
}

export interface TrainingProfileProps {
  profile: ProfileRead;
  /** The server's day, from which the dates of the curves are said. */
  today: string;
  /** « Réessayer » under a profile that could not be read. */
  onRetryProfile: () => void;
  /**
   * The page already shows « Pas pu actualiser » (#520), or the band « Hors connexion » (#463):
   * the tab does not say it a second time.
   */
  pageRefreshFailed?: boolean;
}

/**
 * The tab « Profil » (#328, mockup section 6): the pains followed, each with its level, what wakes
 * it, and the curve of its intensity; « Ajouter » follows a new one. Then the rest of the profile:
 * the equipment and the availability, or « Profil indisponible » when it could not be read.
 */
export function TrainingProfile({
  profile,
  today,
  onRetryProfile,
  pageRefreshFailed = false,
}: TrainingProfileProps) {
  const { load, retry, reread } = useFocusLoad(readPains);
  const [adding, setAdding] = useState(false);

  async function save(pain: NewPain): Promise<SendOutcome> {
    try {
      await trainingApi.createPain(pain);
    } catch (error) {
      return { ok: false, message: failureMessage(failureOf(error)) };
    }
    setAdding(false);
    AccessibilityInfo.announceForAccessibility(`Douleur suivie : ${pain.zone}`);
    reread();
    return { ok: true };
  }

  if (load.stage === 'loading') return <Text style={trainingStyles.hint}>Chargement…</Text>;
  // Under the band « Hors connexion » (#463), the failure of the network is not said again.
  if (load.stage === 'failed' && load.offline === true) {
    return <Text style={trainingStyles.hint}>Les douleurs s’afficheront avec le réseau.</Text>;
  }
  if (load.stage === 'failed') return <TabFailure message={load.message} onRetry={retry} />;
  return (
    <View testID="training-profile" style={trainingStyles.tab}>
      {load.refreshFailed === true && !pageRefreshFailed && <RefreshFailed onRetry={retry} />}
      <SectionHeader title="Mes douleurs">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Ajouter une douleur"
          style={styles.add}
          onPress={() => {
            setAdding(true);
          }}
        >
          <Text style={styles.addText}>Ajouter</Text>
        </Pressable>
      </SectionHeader>
      {load.value.length === 0 ? (
        <Text style={trainingStyles.hint}>Aucune douleur suivie.</Text>
      ) : (
        <View style={trainingStyles.card}>
          {load.value.map((followed) => (
            <PainCard key={followed.pain.id} {...followed} today={today} />
          ))}
        </View>
      )}
      <SectionHeader title="Le reste du profil" />
      {!profile.ok && (
        <TabFailure
          message="Profil indisponible."
          onRetry={onRetryProfile}
          testID="training-profile-failed"
        />
      )}
      {profile.ok && profile.profile === null && (
        <Text style={trainingStyles.hint}>
          Pas encore de profil : Murphy le remplit avec toi en construisant ton programme.
        </Text>
      )}
      {profile.ok && profile.profile !== null && (
        <View style={trainingStyles.card}>
          <ProfileRow name="Matériel" value={equipmentLabel(profile.profile.equipment)} />
          <ProfileRow
            name="Disponibilités"
            value={availabilityLabel(profile.profile.availability)}
          />
        </View>
      )}
      {adding && (
        <TrainingPainPanel
          save={save}
          onClose={() => {
            setAdding(false);
          }}
        />
      )}
    </View>
  );
}

/**
 * One pain: its zone and its last level, lit by its light (`painTone`), since when and what wakes
 * it, and the curve of its intensity, its ends dated from the server's day.
 */
function PainCard({ pain, logs, today }: FollowedPain & { today: string }) {
  const readings = logs === null ? [] : painReadings(logs);
  const tone = logs === null ? null : painTone(logs);
  const first = readings[0];
  const last = readings[readings.length - 1];
  const details = painDetails(pain);
  const dated = (reading: { value: number; day: string }) =>
    `${relativeDay(reading.day, today)} · ${String(reading.value)}`;
  return (
    <View testID="training-pain" style={styles.pain}>
      <View style={styles.painHead}>
        <Text style={[trainingStyles.rowName, trainingStyles.rowTexts]}>{pain.zone}</Text>
        {last !== undefined && tone !== null && (
          <Text style={[styles.level, toneStyles[tone]]}>{`${String(last.value)}/10`}</Text>
        )}
      </View>
      {details !== '' && <Text style={trainingStyles.rowMeta}>{details}</Text>}
      {logs === null && <Text style={trainingStyles.rowMeta}>Relevés indisponibles.</Text>}
      {logs !== null && first === undefined && (
        <Text style={trainingStyles.rowMeta}>Pas encore de relevé.</Text>
      )}
      {first !== undefined && last !== undefined && tone !== null && (
        <LineChart
          values={readings.map((reading) => reading.value)}
          min={0}
          max={10}
          color={toneStyles[tone].color}
          label={
            readings.length === 1
              ? `${String(last.value)}/10 en 1 relevé`
              : `De ${String(first.value)}/10 à ${String(last.value)}/10 en ${String(readings.length)} relevés`
          }
          startLabel={dated(first)}
          endLabel={readings.length > 1 ? dated(last) : undefined}
          height={46}
        />
      )}
    </View>
  );
}

/** A line of the rest of the profile: its name, and its value at right. */
function ProfileRow({ name, value }: { name: string; value: string }) {
  return (
    <View style={trainingStyles.row}>
      <Text style={trainingStyles.rowName}>{name}</Text>
      <Text style={[trainingStyles.rowMeta, styles.profileValue]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  add: { minHeight: MIN_TOUCH, minWidth: MIN_TOUCH, justifyContent: 'center' },
  addText: { color: colors.accent, fontFamily: fontFamily.semiBold, fontSize: fontSize.body },
  pain: {
    gap: spacing[1],
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[3],
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  painHead: { flexDirection: 'row', alignItems: 'center', gap: spacing[2] },
  level: {
    overflow: 'hidden',
    borderRadius: 999,
    paddingHorizontal: spacing[2],
    paddingVertical: 2,
    fontFamily: fontFamily.bold,
    fontSize: 12,
  },
  profileValue: { flex: 1, textAlign: 'right' },
});

const toneStyles = StyleSheet.create({
  green: { color: colors.success, backgroundColor: colors.successBackground },
  orange: {
    color: trainingColors.painOrange,
    backgroundColor: trainingColors.painOrangeBackground,
  },
  red: { color: colors.danger, backgroundColor: colors.dangerBackground },
});
