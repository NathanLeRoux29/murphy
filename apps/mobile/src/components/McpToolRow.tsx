import type { McpTool } from '@murphy/shared';
import type { LucideIcon } from 'lucide-react-native';
import { StyleSheet, Text, View } from 'react-native';

import { toolHint, type McpTone } from '../format/mcp';
import { colors, fontFamily, fontSize, serviceColors, spacing } from '../theme';
import { Icon } from './Icon';
import { Eye, TriangleAlert } from './icons';
import { McpButton, McpSwitch } from './McpParts';

/** The look of a badge: green (read-only), yellow (changed), violet (new), grey (unusable). */
type BadgeTone = 'success' | 'warning' | 'accent' | 'muted';

interface Badge {
  text: string;
  tone: BadgeTone;
  icon?: LucideIcon;
}

/**
 * The badges of a tool (maquette MCP, parties 3 and 6): what the server announces, what changed,
 * a new tool, a tool Murphy cannot use or the server no longer lists.
 */
export function badgesOf(tool: McpTool): Badge[] {
  const badges: Badge[] = [];
  const readOnlyChanged = tool.changes.includes('readOnly');
  if (tool.readOnly) badges.push({ text: 'Lecture seule annoncée', tone: 'success', icon: Eye });
  if (tool.changes.includes('description')) {
    badges.push({ text: 'Description changée', tone: 'warning', icon: TriangleAlert });
  }
  if (tool.changes.includes('schema')) {
    badges.push({ text: 'Schéma changé', tone: 'warning', icon: TriangleAlert });
  }
  if (readOnlyChanged) {
    badges.push({
      text: tool.readOnly ? 'Lecture seule ajoutée' : 'Lecture seule retirée',
      tone: 'warning',
      icon: TriangleAlert,
    });
  }
  if (tool.review === 'new') badges.push({ text: 'Nouvel outil', tone: 'accent' });
  if (tool.refused === 'too_big') badges.push({ text: 'Trop gros pour Murphy', tone: 'muted' });
  else if (tool.refused !== undefined) {
    badges.push({ text: 'Outil illisible pour Murphy', tone: 'muted' });
  }
  if (!tool.present) badges.push({ text: 'Retiré par le serveur', tone: 'muted' });
  return badges;
}

const HINT_COLORS: Readonly<Record<McpTone, string>> = Object.freeze({
  muted: colors.textSecondary,
  warning: colors.warning,
  success: colors.success,
});

export interface McpToolRowProps {
  tool: McpTool;
  /** A switch of this tool is being written: both wait. */
  busy: boolean;
  /** « J'ai lu » is being sent. */
  acking: boolean;
  /** Why the server refused the last switch, in red under the tool. */
  error: string | null;
  /** What « J'ai lu » leaves under the validation while it stays on. */
  readNote: string | null;
  onToggleEnabled: () => void;
  onToggleConfirm: () => void;
  onAck: () => void;
}

/**
 * A tool of a server (maquette MCP, partie 3): its name and description as the server gives them,
 * in plain text, its badges, its switch, then « Demander une validation » and the small text under
 * it. A changed tool shows « Avant / Maintenant » when its description changed, and « J'ai lu »:
 * it stays paused until then, its validation not to be switched off.
 */
export function McpToolRow({
  tool,
  busy,
  acking,
  error,
  readNote,
  onToggleEnabled,
  onToggleConfirm,
  onAck,
}: McpToolRowProps) {
  const unusable = tool.refused !== undefined || !tool.present;
  const paused = tool.review === 'changed';
  // While paused, the validation cannot be switched off: no suggestion to do it, only « Remise
  // par sécurité » when the change put it back.
  const hint =
    readNote !== null && tool.enabled && tool.confirm
      ? { text: readNote, tone: 'warning' as const }
      : paused && !tool.confirmRestored
        ? null
        : toolHint(tool);
  const badges = badgesOf(tool);
  return (
    <View testID={`tool-${tool.name}`} style={styles.tool}>
      <View style={styles.top}>
        <View style={styles.text}>
          <Text style={[styles.name, !tool.enabled && styles.nameOff]}>{tool.name}</Text>
          <Text style={styles.description}>{tool.description}</Text>
          {badges.length > 0 && (
            <View style={styles.badges}>
              {badges.map((badge) => (
                <View key={badge.text} style={[styles.badge, badgeStyles[badge.tone]]}>
                  {badge.icon !== undefined && (
                    <Icon icon={badge.icon} size={12} color={BADGE_COLORS[badge.tone]} />
                  )}
                  <Text style={[styles.badgeText, { color: BADGE_COLORS[badge.tone] }]}>
                    {badge.text}
                  </Text>
                </View>
              ))}
            </View>
          )}
        </View>
        <McpSwitch
          label={tool.name}
          checked={tool.enabled}
          // A tool Murphy cannot use, or gone, may still be switched off, never on.
          disabled={busy || (unusable && !tool.enabled)}
          busy={busy}
          onPress={onToggleEnabled}
        />
      </View>
      {paused && (
        <View style={styles.diff}>
          {tool.changes.includes('description') && tool.previousDescription !== undefined && (
            <>
              <Text style={styles.diffWord}>Avant</Text>
              <Text style={styles.before}>{tool.previousDescription}</Text>
              <Text style={styles.diffWord}>Maintenant</Text>
              <Text style={styles.after}>{tool.description}</Text>
            </>
          )}
          <Text style={styles.pause}>
            En pause : Murphy ne le propose plus tant que tu n’as pas touché « J’ai lu ».
          </Text>
          <McpButton
            label="J’ai lu"
            kind="secondary"
            disabled={acking}
            busy={acking}
            onPress={onAck}
          />
        </View>
      )}
      {error !== null && (
        <Text accessibilityLiveRegion="polite" style={styles.error}>
          {error}
        </Text>
      )}
      <View style={[styles.validation, !tool.enabled && styles.validationOff]}>
        <Text style={styles.validationText}>Demander une validation</Text>
        <McpSwitch
          label={`Demander une validation pour ${tool.name}`}
          checked={tool.confirm}
          disabled={busy || !tool.enabled || paused || unusable}
          busy={busy}
          onPress={onToggleConfirm}
        />
      </View>
      {hint !== null && (
        <Text style={[styles.hint, { color: HINT_COLORS[hint.tone] }]}>{hint.text}</Text>
      )}
    </View>
  );
}

const BADGE_COLORS: Readonly<Record<BadgeTone, string>> = Object.freeze({
  success: colors.success,
  warning: colors.warning,
  accent: colors.accent,
  muted: colors.textSecondary,
});

const styles = StyleSheet.create({
  tool: {
    paddingHorizontal: spacing[3],
    paddingTop: spacing[3],
    paddingBottom: spacing[1],
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing[3] },
  text: { flex: 1, minWidth: 0, paddingTop: 2 },
  name: {
    color: colors.textStrong,
    fontFamily: fontFamily.mono,
    fontSize: 14.5,
    fontWeight: '600',
  },
  nameOff: { color: colors.textSecondary },
  description: {
    marginTop: 2,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: spacing[2],
    paddingVertical: 1,
    borderRadius: 6,
    borderWidth: 1,
  },
  badgeText: { fontFamily: fontFamily.semiBold, fontSize: 12 },
  diff: {
    marginVertical: 6,
    padding: spacing[2],
    gap: 2,
    borderWidth: 1,
    borderColor: serviceColors.changedBorder,
    borderRadius: 8,
    backgroundColor: colors.background,
  },
  diffWord: {
    color: colors.textSecondary,
    fontFamily: fontFamily.bold,
    fontSize: fontSize.caption,
  },
  before: {
    marginBottom: 4,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    textDecorationLine: 'line-through',
  },
  after: {
    marginBottom: 4,
    color: colors.textStrong,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    backgroundColor: serviceColors.inserted,
  },
  pause: {
    marginBottom: 6,
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
  },
  error: {
    marginTop: 4,
    color: colors.danger,
    fontFamily: fontFamily.medium,
    fontSize: fontSize.caption,
  },
  validation: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing[3],
    marginLeft: spacing[3],
    paddingLeft: spacing[3],
    borderLeftWidth: 2,
    borderLeftColor: colors.borderStrong,
  },
  validationOff: { opacity: 0.35 },
  validationText: {
    flex: 1,
    color: colors.text,
    fontFamily: fontFamily.regular,
    fontSize: 14,
  },
  hint: {
    marginLeft: 26,
    marginBottom: spacing[2],
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    lineHeight: 18,
  },
});

const badgeStyles = StyleSheet.create({
  success: { backgroundColor: colors.successBackground, borderColor: serviceColors.readOnlyBorder },
  warning: { backgroundColor: colors.warningBackground, borderColor: serviceColors.changedBorder },
  accent: { backgroundColor: colors.accentDim, borderColor: serviceColors.newBorder },
  muted: { backgroundColor: colors.userBubble, borderColor: colors.borderStrong },
});
