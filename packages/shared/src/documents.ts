import { z } from 'zod';

/** The heaviest document the server takes (`POST /documents`). */
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

/** The longest name of a document the server keeps, in characters; a longer one is cut. */
export const MAX_DOCUMENT_NAME_LENGTH = 200;

/**
 * The header of `POST /documents` that carries the name of the file, UTF-8 percent-encoded
 * (`encodeURIComponent`): shown to the owner and the model, never used for a path.
 */
export const DOCUMENT_NAME_HEADER = 'x-document-name';

/** The messages the owner reads under the field when a document is refused. */
export const DOCUMENT_TOO_LARGE_MESSAGE = 'Ce document dépasse 20 Mo.';
export const PDF_PASSWORD_MESSAGE =
  'Ce PDF est protégé par un mot de passe : Murphy ne peut pas le lire.';
export const DOCUMENT_PASSWORD_MESSAGE =
  'Ce document est protégé par un mot de passe : Murphy ne peut pas le lire.';
export const DOCUMENT_UNSUPPORTED_MESSAGE =
  'Ce type de fichier n’est pas pris en charge (PDF, Word, tableur ou texte).';
export const DOCUMENT_UNREADABLE_MESSAGE =
  'Ce document est illisible : Murphy ne peut pas le lire.';
/** Beyond the bounds of the reading: too much once unzipped, too long to read, out of memory. */
export const DOCUMENT_TOO_COMPLEX_MESSAGE =
  'Ce document est trop complexe : Murphy ne peut pas le lire.';
/** Too many documents already wait their turn to be read (503): sent again later, it will be. */
export const DOCUMENTS_BUSY_MESSAGE =
  'Murphy lit déjà plusieurs documents : réessaie dans un instant.';

/**
 * What a document is, recognized by its content: a PDF with text, a PDF without any (scanned), a
 * Word document, a spreadsheet (one sheet for a CSV), a text.
 */
export const documentKindSchema = z.enum(['pdf', 'pdf-scanned', 'word', 'sheet', 'text']);

export type DocumentKind = z.infer<typeof documentKindSchema>;

const countSchema = z.int().min(1);

/** A document stored by the server: the answer of `POST /documents`. */
export const documentSchema = z.object({
  id: z.uuid(),
  name: z.string().min(1).max(MAX_DOCUMENT_NAME_LENGTH),
  kind: documentKindSchema,
  bytes: z.int().min(1).max(MAX_DOCUMENT_BYTES),
  /** A PDF's pages, those of a Word document when it says so. */
  pages: countSchema.optional(),
  /** A spreadsheet's sheets. */
  sheets: countSchema.optional(),
});

/** Named apart from the DOM's `Document`. */
export type DocumentFile = z.infer<typeof documentSchema>;

/** The most attachments one message carries, photos and documents together. */
export const MAX_ATTACHMENTS_PER_MESSAGE = 3;

/**
 * The message of the 400 the server answers when a document of a message is unknown (deleted an
 * hour after its upload, with no message to carry it) or already taken by a message: the app
 * sends the document again, then the message.
 */
export const DOCUMENT_EXPIRED_MESSAGE = 'Un document a expiré ou a déjà été envoyé : renvoie-le.';
