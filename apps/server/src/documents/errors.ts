/**
 * Why a document cannot be read: not a kind Murphy reads, protected by a password, damaged, or
 * beyond the bounds of the extraction (too many entries, too much once unzipped, too long).
 */
export type DocumentFailure = 'unsupported' | 'password' | 'unreadable' | 'too_complex';

/** A document refused by the extraction, for a reason the owner is told. */
export class DocumentError extends Error {
  constructor(readonly reason: DocumentFailure) {
    super(`Document refused (${reason}).`);
    this.name = 'DocumentError';
  }
}
