import type { McpCard } from '@murphy/shared';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import {
  codePoints,
  holdsLongText,
  mcpArgRows,
  mcpRawJson,
  plainServiceText,
  type McpArgRow,
  type McpArgValue,
} from '../format/mcpCard';
import { colors, fontFamily, fontSize, iconSize, MIN_TOUCH, radii, spacing } from '../theme';
import { HIDDEN } from './common';
import { Icon } from './Icon';
import { ChevronRight } from './icons';

/** How many lines a long text shows before « Lire tout ». */
const FOLDED_LINES = 3;

/** A description longer than this, in code points, is folded until « Lire tout ». */
const LONG_DESCRIPTION = 160;

export interface McpCardBodyProps {
  /**
   * Prefixes the test ids: `<testID>-description`, `<testID>-arg-<key>` (`<key>.<key>` set in),
   * `<testID>-arg-<key>-text`, `<testID>-arg-<key>-rows`, `<testID>-raw`.
   */
  testID: string;
  card: McpCard;
  /** The tool is said elsewhere (the heading of the card): screen readers skip it here. */
  toolHidden?: boolean;
  /** Whether the description of the tool shows: the detail of a decided card leaves it out. */
  withDescription?: boolean;
}

/**
 * The body of the card of a tool of a service (maquette MCP, section 5), in `ActionCard`: the
 * original name of the tool, its description, the arguments that will go, readable (a row per key,
 * long texts folded, chips, objects set in), and « Voir tel quel » for the exact JSON. Everything
 * in it comes from the service or from the model: plain text, never markup nor a link.
 */
export function McpCardBody({
  testID,
  card,
  toolHidden = false,
  withDescription = true,
}: McpCardBodyProps) {
  const { rows, more } = useMemo(() => mcpArgRows(card), [card]);
  const [raw, setRaw] = useState(false);
  const description = plainServiceText(card.description);
  return (
    <>
      <Text style={styles.tool} {...(toolHidden && HIDDEN)}>
        {plainServiceText(card.tool)}
      </Text>
      {withDescription && (
        <FoldedText
          testID={`${testID}-description`}
          text={description}
          long={codePoints(description) > LONG_DESCRIPTION || description.split('\n').length > 3}
          style={styles.description}
        />
      )}
      {rows.length > 0 && (
        <View style={styles.args}>
          {rows.map((row) => (
            <ArgRow key={row.key} testID={`${testID}-arg-${row.key}`} row={row} />
          ))}
          <More count={more} />
        </View>
      )}
      <Pressable
        testID={`${testID}-raw-toggle`}
        accessibilityRole="button"
        accessibilityLabel="Voir tel quel"
        accessibilityHint={raw ? 'Masque le JSON envoyé' : 'Montre le JSON exact envoyé'}
        accessibilityState={{ expanded: raw }}
        style={styles.toggle}
        onPress={() => {
          setRaw(!raw);
        }}
      >
        <Text style={styles.toggleText}>Voir tel quel</Text>
        <View style={raw && styles.turned}>
          <Icon icon={ChevronRight} size={iconSize.small} color={colors.accent} />
        </View>
      </Pressable>
      {raw && <RawJson testID={`${testID}-raw`} card={card} />}
    </>
  );
}

/** The exact JSON, built only once « Voir tel quel » is touched. */
function RawJson({ testID, card }: { testID: string; card: McpCard }) {
  const json = useMemo(() => mcpRawJson(card.args), [card]);
  return (
    <Text testID={testID} selectable style={styles.raw}>
      {json}
    </Text>
  );
}

/** A text folded to three lines, with « Lire tout » under it when it is long. */
function FoldedText({
  testID,
  text,
  long,
  style,
}: {
  testID: string;
  text: string;
  long: boolean;
  style: object;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Text testID={testID} style={style} {...(long && !open && { numberOfLines: FOLDED_LINES })}>
        {text}
      </Text>
      {long && <ReadAll open={open} onToggle={setOpen} />}
    </>
  );
}

function ReadAll({ open, onToggle }: { open: boolean; onToggle: (open: boolean) => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={open ? 'Réduire' : 'Lire tout'}
      accessibilityState={{ expanded: open }}
      style={styles.toggle}
      onPress={() => {
        onToggle(!open);
      }}
    >
      <Text style={styles.toggleText}>{open ? 'Réduire' : 'Lire tout'}</Text>
      {!open && <Icon icon={ChevronRight} size={iconSize.small} color={colors.accent} />}
    </Pressable>
  );
}

/** « et 3 autres, dans Voir tel quel »: what a bounded list or object leaves out. */
function More({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <Text style={styles.more}>
      {`et ${String(count)} ${count > 1 ? 'autres' : 'autre'}, dans « Voir tel quel »`}
    </Text>
  );
}

/**
 * A row: its key (or title) and its value, read as one; an object's rows set in below. A long
 * text, even inside a list, is folded: one « Lire tout » under the row unfolds all of it.
 */
function ArgRow({ testID, row }: { testID: string; row: McpArgRow }) {
  const [open, setOpen] = useState(false);
  const { value } = row;
  const key = (
    <Text style={[styles.key, !row.titled && styles.keyCode]} numberOfLines={2}>
      {row.label}
    </Text>
  );
  if (value.kind === 'object') {
    return (
      <View>
        <View testID={testID} accessible accessibilityLabel={row.spoken} style={styles.row}>
          {key}
        </View>
        <View testID={`${testID}-rows`} style={styles.sub}>
          {value.rows.map((child) => (
            <ArgRow key={child.key} testID={`${testID}.${child.key}`} row={child} />
          ))}
          <More count={value.more} />
        </View>
      </View>
    );
  }
  const long = holdsLongText(value);
  return (
    <View>
      <View testID={testID} accessible accessibilityLabel={row.spoken} style={styles.row}>
        {key}
        <View style={styles.value}>
          {value.kind === 'text' ? (
            <Text
              testID={`${testID}-text`}
              style={styles.valueText}
              {...(long && !open && { numberOfLines: FOLDED_LINES })}
            >
              {value.text}
            </Text>
          ) : (
            <Value value={value} open={open} />
          )}
        </View>
      </View>
      {long && <ReadAll open={open} onToggle={setOpen} />}
    </View>
  );
}

/**
 * A value inside a row, or an item of a list: never a button, the row is read as one; its long
 * texts folded until the « Lire tout » of the row (`open`).
 */
function Value({ value, open }: { value: McpArgValue; open: boolean }) {
  switch (value.kind) {
    case 'text':
      return (
        <Text
          style={styles.valueText}
          {...(value.long && !open && { numberOfLines: FOLDED_LINES })}
        >
          {value.text}
        </Text>
      );
    case 'chips':
      return (
        <View style={styles.chips}>
          {value.items.map((item, index) => (
            // A list may hold the same value twice: its place is its key.
            <Text key={index} style={styles.chip}>
              {item}
            </Text>
          ))}
        </View>
      );
    case 'bullets':
      return (
        <View style={styles.bullets}>
          {value.items.map((item, index) =>
            item.kind === 'text' ? (
              <Text
                key={index}
                style={styles.valueText}
                {...(item.long && !open && { numberOfLines: FOLDED_LINES })}
              >
                {`• ${item.text}`}
              </Text>
            ) : (
              <View key={index} style={styles.bulletRow}>
                <Text style={styles.valueText}>•</Text>
                <View style={styles.value}>
                  <Value value={item} open={open} />
                </View>
              </View>
            ),
          )}
          <More count={value.more} />
        </View>
      );
    case 'object':
      return (
        <View style={styles.subInList}>
          {value.rows.map((child) => (
            <View key={child.key} style={styles.row}>
              <Text style={[styles.key, !child.titled && styles.keyCode]} numberOfLines={2}>
                {child.label}
              </Text>
              <View style={styles.value}>
                <Value value={child.value} open={open} />
              </View>
            </View>
          ))}
          <More count={value.more} />
        </View>
      );
  }
}

const styles = StyleSheet.create({
  tool: {
    color: colors.textStrong,
    fontFamily: fontFamily.mono,
    fontSize: fontSize.body - 1,
    fontWeight: '700',
  },
  description: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  /** The arguments, in a frame darker than the card (maquette, `.args`). */
  args: {
    gap: spacing[1] + 2,
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.control,
    backgroundColor: colors.background,
  },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing[2] + 2 },
  key: {
    flexShrink: 0,
    maxWidth: '40%',
    paddingTop: 2,
    color: colors.textSecondary,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  /** A key as the service names it: in code letters. */
  keyCode: { fontFamily: fontFamily.mono, fontSize: fontSize.caption - 0.5 },
  value: { flex: 1, minWidth: 0 },
  valueText: { color: colors.text, fontFamily: fontFamily.regular, fontSize: fontSize.caption + 1 },
  /** An object set in, under a rule (maquette, `.args dd.sub`). */
  sub: {
    gap: spacing[1] + 2,
    marginTop: spacing[1] + 2,
    paddingLeft: spacing[3],
    borderLeftWidth: 2,
    borderLeftColor: colors.borderStrong,
  },
  subInList: {
    gap: spacing[1],
    paddingLeft: spacing[2],
    borderLeftWidth: 2,
    borderLeftColor: colors.borderStrong,
  },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing[1] },
  chip: {
    overflow: 'hidden',
    paddingHorizontal: spacing[2],
    borderRadius: 6,
    backgroundColor: colors.userBubble,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  bullets: { gap: 2 },
  bulletRow: { flexDirection: 'row', gap: spacing[1] + 2 },
  more: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  /** « Lire tout », « Voir tel quel »: a link-like button of 44 px (maquette, `.readall`). */
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: spacing[1],
    minHeight: MIN_TOUCH,
  },
  toggleText: {
    color: colors.accent,
    fontFamily: fontFamily.semiBold,
    fontSize: fontSize.caption,
  },
  /** Open: the chevron turns up (maquette, `.readall[aria-expanded=true]`). */
  turned: { transform: [{ rotate: '-90deg' }] },
  /** The exact JSON (maquette, `.raw`). */
  raw: {
    paddingHorizontal: spacing[3],
    paddingVertical: spacing[2],
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.control,
    backgroundColor: colors.background,
    color: colors.text,
    fontFamily: fontFamily.mono,
    fontSize: 12,
    lineHeight: 18,
  },
});
