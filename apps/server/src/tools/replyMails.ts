/** A mail the reply was given: by a search, a read, or a message of the server. */
export interface GivenMail {
  id: string;
  threadId: string;
  /** Its subject, as the mail holds it: for the bubbles only. */
  subject: string;
}

/**
 * The mails one reply was given, and their attachments: `gmail_show` shows only those, so that
 * the model never makes the app show a mail it did not read; the bubbles of `gmail_read` and
 * `gmail_attachment` name them. One per reply, with its sources (`ReplySources.mails`).
 */
export class ReplyMails {
  /** Id → the mail. */
  readonly #mails = new Map<string, GivenMail>();
  /** Thread id → the subject of its newest mail given. */
  readonly #threadSubjects = new Map<string, string>();
  /** `messageId attachmentId` → the name of the attachment. */
  readonly #attachments = new Map<string, string>();

  /** A mail the reply was given. */
  add(mail: GivenMail): void {
    this.#mails.set(mail.id, { ...mail });
    this.#threadSubjects.set(mail.threadId, mail.subject);
  }

  /** Whether the reply was given this mail. */
  has(id: string): boolean {
    return this.#mails.has(id);
  }

  /** The subject of the mail, else of the thread, when the reply was given one; never blank. */
  subjectOf({
    messageId,
    threadId,
  }: {
    messageId?: string;
    threadId?: string;
  }): string | undefined {
    const subject =
      messageId !== undefined
        ? this.#mails.get(messageId)?.subject
        : threadId !== undefined
          ? this.#threadSubjects.get(threadId)
          : undefined;
    return subject === undefined || subject.trim() === '' ? undefined : subject;
  }

  /** An attachment of a mail, seen by a read of the reply. */
  addAttachment(messageId: string, attachmentId: string, name: string): void {
    this.#attachments.set(attachmentKey(messageId, attachmentId), name);
  }

  /** The name of an attachment the reply saw; `undefined` otherwise. */
  attachmentName(messageId: string, attachmentId: string): string | undefined {
    return this.#attachments.get(attachmentKey(messageId, attachmentId));
  }
}

/** A space, which no id of Gmail holds, keeps the two apart. */
function attachmentKey(messageId: string, attachmentId: string): string {
  return `${messageId} ${attachmentId}`;
}
