import type { Source } from '@murphy/shared';
import { memo } from 'react';
import { Alert, Linking, Pressable, StyleSheet, Text, View } from 'react-native';

import { isPublicWebAddress } from '../format/addresses';
import { openableUrl } from '../format/links';
import { displaySite, siteInitial } from '../format/sites';
import { colors, fontFamily, fontSize, MIN_TOUCH, spacing } from '../theme';

export interface CitedSourcesProps {
  /** The sources the reply cites, numbered 1, 2, 3… as its text shows them. */
  sources: readonly Source[];
  /** Whether the list shows under the pill. */
  expanded: boolean;
  /** Called when the pill is touched: shows or hides the list. */
  onToggle: () => void;
}

/** How many sites the pill shows by their initial. */
const INITIALS_SHOWN = 3;
const INITIAL_SIZE = spacing[6];
/** How much of a local address the warning shows, in characters. */
const SHOWN_ADDRESS_LENGTH = 80;

/** « 1 source », « 2 sources ». */
function countLabel(count: number): string {
  return `${String(count)} ${count > 1 ? 'sources' : 'source'}`;
}

function open(url: string): void {
  // Nothing to report if no app opens it: the source simply does nothing.
  Linking.openURL(url).catch(() => undefined);
}

function shownAddress(url: string): string {
  return url.length > SHOWN_ADDRESS_LENGTH ? `${url.slice(0, SHOWN_ADDRESS_LENGTH)}…` : url;
}

/**
 * Opens a source in the browser, with the rules of the links of a reply: web addresses only. A
 * source Murphy did not read never went through the server's check: an address that is not
 * public (the phone, the home network) opens only once the owner confirms.
 */
function openSource({ url }: Source): void {
  const openable = openableUrl(url);
  if (openable === null || !/^https?:/.test(openable)) return;
  if (isPublicWebAddress(openable)) {
    open(openable);
    return;
  }
  Alert.alert(
    'Adresse locale',
    `Cette source mène à ${shownAddress(openable)}, une adresse de l’appareil ou du réseau local, pas un site public.`,
    [
      { text: 'Annuler', style: 'cancel' },
      {
        text: 'Ouvrir quand même',
        onPress: () => {
          open(openable);
        },
      },
    ],
  );
}

/**
 * Under a reply of Murphy that cites sources: a pill with the initials of the first sites and
 * « N sources », which shows or hides the list (number, site, title). Nothing without sources.
 */
export const CitedSources = memo(function CitedSources({
  sources,
  expanded,
  onToggle,
}: CitedSourcesProps) {
  if (sources.length === 0) return null;
  const label = countLabel(sources.length);
  return (
    <View style={styles.container}>
      <Pressable
        testID="sources-pill"
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={
          expanded ? 'Masque la liste des sources' : 'Affiche la liste des sources'
        }
        accessibilityState={{ expanded }}
        style={styles.pill}
        onPress={onToggle}
      >
        {/* The pill already says how many: the initials are for the eye only. */}
        <View
          style={styles.initials}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {sources.slice(0, INITIALS_SHOWN).map((item, index) => (
            <View key={item.number} style={[styles.initial, index > 0 && styles.overlap]}>
              <Text testID="source-initial" style={styles.initialText}>
                {siteInitial(item.site)}
              </Text>
            </View>
          ))}
        </View>
        <Text style={styles.pillText}>{label}</Text>
        <Text style={styles.chevron}>{expanded ? '\u25b4' : '\u25be'}</Text>
      </Pressable>
      {expanded && (
        <View style={styles.list}>
          {sources.map((item) => {
            const site = displaySite(item.site);
            return (
              <Pressable
                key={item.number}
                testID={`source-${String(item.number)}`}
                accessibilityRole="link"
                accessibilityLabel={`Source ${String(item.number)} : ${site}, ${item.title}`}
                accessibilityHint="Ouvre la source dans le navigateur"
                style={styles.row}
                onPress={() => {
                  openSource(item);
                }}
              >
                <Text style={styles.number}>{item.number}</Text>
                <View style={styles.rowText}>
                  <Text style={styles.site} numberOfLines={1}>
                    {site}
                  </Text>
                  <Text style={styles.title} numberOfLines={2}>
                    {item.title}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { paddingHorizontal: spacing[4], paddingBottom: spacing[2] },
  pill: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2],
    minHeight: MIN_TOUCH,
    paddingHorizontal: spacing[3],
    borderRadius: MIN_TOUCH / 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  initials: { flexDirection: 'row' },
  initial: {
    width: INITIAL_SIZE,
    height: INITIAL_SIZE,
    borderRadius: INITIAL_SIZE / 2,
    borderWidth: 1,
    borderColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.userBubble,
  },
  overlap: { marginLeft: -spacing[2] },
  initialText: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  pillText: { color: colors.text, fontFamily: fontFamily.medium, fontSize: fontSize.caption },
  chevron: { color: colors.textSecondary, fontSize: fontSize.caption },
  list: { marginTop: spacing[1] },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    minHeight: MIN_TOUCH,
    paddingVertical: spacing[1],
  },
  number: {
    minWidth: spacing[4],
    color: colors.accent,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
    textAlign: 'center',
  },
  rowText: { flex: 1 },
  site: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: fontSize.caption },
  title: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.body },
});
