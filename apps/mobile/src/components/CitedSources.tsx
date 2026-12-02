import type { Source } from '@murphy/shared';
import { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { openWebLink } from '../format/links';
import { siteInitial } from '../format/sites';
import { colors, fontFamily, fontSize, MIN_TOUCH, radii, sourceColors, spacing } from '../theme';

export interface CitedSourcesProps {
  /** The sources the reply cites, numbered 1, 2, 3… as its text shows them. */
  sources: readonly Source[];
  /** Whether the list shows under the pill. */
  expanded: boolean;
  /** Called when the pill is touched: shows or hides the list. */
  onToggle: () => void;
  /** The number of the source to show out in the list (a number touched in the text). */
  highlighted?: number | undefined;
}

// Sizes of mockup C (step 3), validated by the owner.
/** How many sites the pill shows by their initial. */
const INITIALS_SHOWN = 3;
const PILL_INITIAL_SIZE = 22;
/** How much each initial of the pill covers the one before it. */
const PILL_INITIAL_OVERLAP = 6;
/** The ring that parts the overlapping initials, in the colour of the pill. */
const PILL_INITIAL_RING = 2;
const PILL_INITIAL_TEXT = 10;
const ROW_INITIAL_SIZE = 26;
const ROW_INITIAL_RADIUS = 7;
const ROW_TEXT = 12;
const ROW_TITLE = 14;
const NUMBER_WIDTH = 14;

/** « 1 source », « 2 sources ». */
function countLabel(count: number): string {
  return `${String(count)} ${count > 1 ? 'sources' : 'source'}`;
}

/** The colour of a source's initial: one per number, so the pill and the list agree. */
function discColor(number: number): string {
  const { discs } = sourceColors;
  return discs[(number - 1) % discs.length] ?? colors.accent;
}

/**
 * Under a reply of Murphy that cites sources: a pill with the initials of the first sites and
 * « N sources », which shows or hides the list (number, initial, site, title). Nothing without
 * sources. The server writes a site whose name mixes scripts in punycode: it is shown as it comes.
 */
export const CitedSources = memo(function CitedSources({
  sources,
  expanded,
  onToggle,
  highlighted,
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
        {/* The pill already says how many: the initials and the chevron are for the eye only. */}
        <View
          style={styles.initials}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {sources.slice(0, INITIALS_SHOWN).map((item, index) => (
            <View
              key={item.number}
              testID="source-initial-circle"
              style={[
                styles.pillInitial,
                index > 0 && styles.overlap,
                { backgroundColor: discColor(item.number) },
              ]}
            >
              <Text testID="source-initial" style={[styles.initialText, styles.pillInitialText]}>
                {siteInitial(item.site)}
              </Text>
            </View>
          ))}
        </View>
        <Text style={styles.pillText}>{label}</Text>
        <Text
          testID="sources-chevron"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.chevron, expanded && styles.chevronExpanded]}
        >
          {'\u2304'}
        </Text>
      </Pressable>
      {expanded && (
        <View testID="sources-list" style={styles.list}>
          {sources.map((item) => (
            <Pressable
              key={item.number}
              testID={`source-${String(item.number)}`}
              accessibilityRole="link"
              accessibilityLabel={`Source ${String(item.number)} : ${item.site}, ${item.title}`}
              accessibilityHint="Ouvre la source dans le navigateur"
              style={[styles.row, item.number === highlighted && styles.highlighted]}
              onPress={() => {
                openWebLink(item.url);
              }}
            >
              <Text style={styles.number}>{item.number}</Text>
              <View
                testID={`source-${String(item.number)}-initial`}
                style={[styles.rowInitial, { backgroundColor: discColor(item.number) }]}
              >
                <Text style={[styles.initialText, styles.rowInitialText]}>
                  {siteInitial(item.site)}
                </Text>
              </View>
              <View style={styles.rowText}>
                <Text style={styles.site} numberOfLines={1}>
                  {item.site}
                </Text>
                <Text style={styles.title} numberOfLines={1}>
                  {item.title}
                </Text>
              </View>
            </Pressable>
          ))}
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
    paddingLeft: spacing[1] + PILL_INITIAL_RING,
    paddingRight: spacing[3],
    borderRadius: MIN_TOUCH / 2,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  initials: { flexDirection: 'row' },
  pillInitial: {
    width: PILL_INITIAL_SIZE,
    height: PILL_INITIAL_SIZE,
    borderRadius: PILL_INITIAL_SIZE / 2,
    borderWidth: PILL_INITIAL_RING,
    borderColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  overlap: { marginLeft: -PILL_INITIAL_OVERLAP },
  initialText: { color: sourceColors.letter, fontFamily: fontFamily.extraBold },
  pillInitialText: { fontSize: PILL_INITIAL_TEXT },
  pillText: { color: colors.text, fontFamily: fontFamily.semiBold, fontSize: fontSize.caption },
  chevron: { color: colors.textSecondary, fontSize: fontSize.caption },
  chevronExpanded: { transform: [{ rotate: '180deg' }] },
  list: {
    marginTop: spacing[2],
    paddingTop: spacing[2],
    gap: 2,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[2] + 2,
    minHeight: MIN_TOUCH,
    paddingVertical: spacing[1] + 2,
    paddingHorizontal: spacing[2],
    borderRadius: radii.control,
  },
  highlighted: { backgroundColor: colors.accentDim },
  number: {
    width: NUMBER_WIDTH,
    color: colors.accent,
    fontFamily: fontFamily.bold,
    fontSize: ROW_TEXT,
    textAlign: 'center',
  },
  rowInitial: {
    width: ROW_INITIAL_SIZE,
    height: ROW_INITIAL_SIZE,
    borderRadius: ROW_INITIAL_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowInitialText: { fontSize: ROW_TEXT },
  rowText: { flex: 1 },
  site: { color: colors.textSecondary, fontFamily: fontFamily.regular, fontSize: ROW_TEXT },
  title: { color: colors.text, fontFamily: fontFamily.regular, fontSize: ROW_TITLE },
});
