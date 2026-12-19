import type { DocumentFile, DocumentKind } from '@murphy/shared';
import { useRecyclingState } from '@shopify/flash-list';
import type { LucideIcon } from 'lucide-react-native';
import { memo, useCallback, useEffect, useRef } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import {
  DOWNLOAD_FAILED_MESSAGE,
  NO_APP_MESSAGE,
  OPEN_FAILED_MESSAGE,
  type OpenOutcome,
} from '../documents/open';
import { documentDetails, documentLabel } from '../format/documents';
import {
  colors,
  documentCardColors,
  fontFamily,
  fontSize,
  iconSize,
  photoOverlayColors,
  radii,
  spacing,
} from '../theme';
import { announcePolitely } from './announcePolitely';
import { Icon } from './Icon';
import { FileSpreadsheet, FileText, ScanText } from './icons';

export interface DocumentCardsProps {
  /** The documents of a message, in the order sent. */
  documents: readonly DocumentFile[];
  /**
   * Downloads a document and gives it to an app of the phone. Without it (no settings yet), a
   * touch does nothing.
   */
  onOpen?: ((document: DocumentFile) => Promise<OpenOutcome>) | undefined;
  /** The message is being sent: a wheel on each card, which does not open. */
  busy?: boolean | undefined;
}

/** The icon of a type (mockup of the documents, section 4), with the name its testID gives. */
const ICONS: Readonly<Record<DocumentKind, { icon: LucideIcon; name: string }>> = Object.freeze({
  pdf: { icon: FileText, name: 'file-text' },
  word: { icon: FileText, name: 'file-text' },
  text: { icon: FileText, name: 'file-text' },
  sheet: { icon: FileSpreadsheet, name: 'file-spreadsheet' },
  'pdf-scanned': { icon: ScanText, name: 'scan-text' },
});

/** What a touch that did not open the document says under its card. */
const MESSAGES: Readonly<Partial<Record<OpenOutcome, string>>> = Object.freeze({
  'no-app': NO_APP_MESSAGE,
  failed: DOWNLOAD_FAILED_MESSAGE,
  'open-failed': OPEN_FAILED_MESSAGE,
});

function ignore(): void {
  // A long press on a card does nothing: no menu, and the text of the bubble is not copied.
}

interface DocumentCardProps {
  document: DocumentFile;
  index: number;
  onOpen: ((document: DocumentFile) => Promise<OpenOutcome>) | undefined;
  busy: boolean;
}

/**
 * One document of a message: the icon of its type, its name on two lines, and the grey line of
 * its type and size. A touch downloads it (a wheel on the card) and opens it with an app of the
 * phone; when it cannot, a message under the card says why, until the next touch.
 */
const DocumentCard = memo(function DocumentCard({
  document,
  index,
  onOpen,
  busy,
}: DocumentCardProps) {
  // Held by the cell: a recycled cell shows another document, without its wheel or its message.
  const [opening, setOpening] = useRecyclingState(false, [document.id]);
  const [outcome, setOutcome] = useRecyclingState<OpenOutcome | null>(null, [document.id]);
  // The document the card shows now, `null` once it is gone: a download that ends after the card
  // shows another document (or no longer shows) leaves neither its wheel nor its message.
  const shown = useRef<string | null>(document.id);
  useEffect(() => {
    shown.current = document.id;
    return () => {
      shown.current = null;
    };
  }, [document.id]);
  const open = useCallback(() => {
    if (onOpen === undefined || busy || opening) return;
    setOutcome(null, true);
    setOpening(true, true);
    void onOpen(document).then((result) => {
      if (shown.current !== document.id) return;
      setOpening(false, true);
      setOutcome(result, true);
      const message = MESSAGES[result];
      if (message !== undefined) announcePolitely(message);
    });
  }, [onOpen, busy, opening, document, setOpening, setOutcome]);
  const { icon, name } = ICONS[document.kind];
  const waiting = busy || opening;
  const label = busy ? `${documentLabel(document)}, en cours d’envoi` : documentLabel(document);
  const message = outcome === null ? undefined : MESSAGES[outcome];
  return (
    <>
      <Pressable
        testID={`document-card-${String(index)}`}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint="Ouvre le document avec une appli du téléphone"
        accessibilityState={{ busy: waiting }}
        style={({ pressed }) => [styles.card, (pressed || opening) && styles.pressed]}
        onPress={open}
        onLongPress={ignore}
      >
        <View testID={`document-tile-${String(index)}`} style={styles.tile}>
          <Icon
            icon={icon}
            size={iconSize.medium}
            color={colors.accent}
            testID={`document-icon-${name}`}
          />
          {waiting && (
            <View testID="document-busy" style={styles.busy}>
              <ActivityIndicator size="small" color={photoOverlayColors.spinner} />
            </View>
          )}
        </View>
        <View testID={`document-text-${String(index)}`} style={styles.text}>
          <Text numberOfLines={2} style={styles.name}>
            {document.name}
          </Text>
          <Text numberOfLines={1} style={styles.details}>
            {documentDetails(document)}
          </Text>
        </View>
      </Pressable>
      {message !== undefined && <Text style={styles.message}>{message}</Text>}
    </>
  );
});

/**
 * The documents of a message of the owner, a card each, under its photos and above its text
 * (mockup of the documents, section 3).
 */
export const DocumentCards = memo(function DocumentCards({
  documents,
  onOpen,
  busy = false,
}: DocumentCardsProps) {
  return documents.map((document, index) => (
    <DocumentCard
      key={`${String(index)}:${document.id}`}
      document={document}
      index={index}
      onOpen={onOpen}
      busy={busy}
    />
  ));
});

/** The name of a card: 15 px, as in the mockup of the documents (between caption and body). */
const NAME_SIZE = 15;

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    minHeight: 60,
    borderRadius: radii.photo,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
  },
  pressed: {
    backgroundColor: documentCardColors.pressed,
    borderColor: documentCardColors.pressedBorder,
  },
  tile: {
    width: 40,
    height: 40,
    borderRadius: radii.photo,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentDim,
  },
  /** The veil and the wheel of the photos, on the tile. */
  busy: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: photoOverlayColors.veil,
  },
  text: { flex: 1, minWidth: 0 },
  name: {
    color: colors.textStrong,
    fontFamily: fontFamily.semiBold,
    fontSize: NAME_SIZE,
    lineHeight: 20,
  },
  details: {
    color: colors.textSecondary,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    lineHeight: 17,
  },
  message: {
    paddingHorizontal: spacing[2],
    color: colors.dangerSoft,
    fontFamily: fontFamily.regular,
    fontSize: fontSize.caption,
    lineHeight: 17,
  },
});
