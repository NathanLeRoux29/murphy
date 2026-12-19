import type { DocumentKind } from '@murphy/shared';
import type { LucideIcon } from 'lucide-react-native';

import { FileSpreadsheet, FileText, ScanText } from './icons';

/** An icon of a document, with the name its testID gives. */
export interface DocumentIcon {
  icon: LucideIcon;
  name: string;
}

const TEXT: DocumentIcon = Object.freeze({ icon: FileText, name: 'file-text' });
const SHEET: DocumentIcon = Object.freeze({ icon: FileSpreadsheet, name: 'file-spreadsheet' });

/**
 * The icon of each type (mockup of the documents, section 4): a sheet of text for a PDF, a Word
 * document and a text, a sheet of cells for a spreadsheet, a scan for a scanned PDF.
 */
export const DOCUMENT_ICONS: Readonly<Record<DocumentKind, DocumentIcon>> = Object.freeze({
  pdf: TEXT,
  word: TEXT,
  text: TEXT,
  sheet: SHEET,
  'pdf-scanned': Object.freeze({ icon: ScanText, name: 'scan-text' }),
});

/** The extensions of the spreadsheets. */
const SHEET_EXTENSIONS: ReadonlySet<string> = new Set(['xlsx', 'xlsm', 'ods', 'csv', 'tsv']);

/**
 * The icon of a document waiting to be sent: by its type once the server read it, by the
 * extension of its name before.
 */
export function pendingDocumentIcon(kind: DocumentKind | undefined, name: string): DocumentIcon {
  if (kind !== undefined) return DOCUMENT_ICONS[kind];
  const dot = name.lastIndexOf('.');
  const extension = dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
  return SHEET_EXTENSIONS.has(extension) ? SHEET : TEXT;
}
