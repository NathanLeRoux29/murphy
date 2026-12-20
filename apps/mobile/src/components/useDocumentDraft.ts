import { MAX_ATTACHMENTS_PER_MESSAGE, type DocumentFile } from '@murphy/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { ApiError, failureMessage } from '../api/errors';
import { documentRefusal, type PickedFile } from '../documents/accepted';
import { pickDocuments } from '../documents/picker';
import { uploadPickedDocument } from '../documents/upload';
import { deletePickedCopy } from '../photos/files';
import { announcePolitely } from './announcePolitely';

/** The copy of a document chosen could not be read on the phone. */
const DOCUMENT_UNREAD = 'Ce document n’a pas pu être lu.';

/**
 * A document of the draft: `document` is `null` while it is being sent to the server (as soon as
 * it is chosen), then what the server made of it.
 */
export interface DraftDocument {
  key: number;
  name: string;
  /** In bytes, as the phone gave it; `null` when it did not say. */
  size: number | null;
  document: DocumentFile | null;
}

/** An upload under way, aborted when its document leaves the draft. */
interface Upload {
  key: number;
  controller: AbortController;
}

/** The message a refused or failed document leaves under the field. */
function failureText(error: unknown): string {
  return error instanceof ApiError ? failureMessage(error.failure) : DOCUMENT_UNREAD;
}

/**
 * The documents of the message being written, before it is sent (mockup of the documents, section
 * 2): each one checked on the phone (type, weight), then sent to the server as soon as it is
 * chosen, which reads it and may still refuse it (a PDF protected by a password). The message
 * carries the ids of the documents the server took. `others` gives how many places the other
 * attachments (the photos) take: 3 attachments at most, together.
 */
export function useDocumentDraft() {
  const [documents, setDocuments] = useState<readonly DraftDocument[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  // Mirrors `documents` for the work that ends after a render: picker, uploads, unmount.
  const current = useRef<readonly DraftDocument[]>([]);
  const uploads = useRef<Upload[]>([]);
  const nextKey = useRef(0);
  // False once the input bar is gone: a picker that answers later is ignored.
  const alive = useRef(true);
  // A picker is open: another one would be refused by the system.
  const picking = useRef(false);

  const update = useCallback((next: readonly DraftDocument[]) => {
    current.current = next;
    setDocuments(next);
  }, []);

  // The input bar unmounts: the uploads under way stop (the server purges the documents no
  // message took).
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const { controller } of uploads.current) controller.abort();
      uploads.current = [];
      current.current = [];
    };
  }, []);

  const fail = useCallback((text: string) => {
    setNotice(text);
    announcePolitely(text);
  }, []);

  /** Sends a document kept in the draft; refused, it leaves the draft with its message. */
  const upload = useCallback(
    (key: number, file: PickedFile) => {
      const controller = new AbortController();
      uploads.current = [...uploads.current, { key, controller }];
      const done = () => {
        uploads.current = uploads.current.filter((item) => item.key !== key);
      };
      uploadPickedDocument(file, controller.signal).then(
        (document) => {
          done();
          const index = current.current.findIndex((item) => item.key === key);
          const item = current.current[index];
          if (item === undefined) return;
          update(current.current.with(index, { ...item, document }));
        },
        (error: unknown) => {
          done();
          const left = current.current.filter((item) => item.key !== key);
          if (left.length === current.current.length) return;
          update(left);
          fail(failureText(error));
        },
      );
    },
    [fail, update],
  );

  /**
   * Adds files chosen or shared, in order, within the places left; those left out have their
   * copy deleted. A refused file is not added, and its message shows.
   */
  const addFiles = useCallback(
    (files: readonly PickedFile[], others: number) => {
      setNotice(null);
      let room = alive.current ? MAX_ATTACHMENTS_PER_MESSAGE - current.current.length - others : 0;
      for (const file of files) {
        const refusal = room > 0 ? documentRefusal(file) : null;
        if (room <= 0 || refusal !== null) {
          deletePickedCopy(file.uri);
          if (refusal !== null) fail(refusal);
          continue;
        }
        room -= 1;
        const key = nextKey.current;
        nextKey.current += 1;
        update([...current.current, { key, name: file.name, size: file.size, document: null }]);
        announcePolitely(`Document ajouté, ${file.name}`);
        upload(key, file);
      }
    },
    [fail, update, upload],
  );

  /** Opens the phone's document picker; `others()` is read once it answers. */
  const pick = useCallback(
    async (others: () => number) => {
      setNotice(null);
      if (picking.current) return;
      picking.current = true;
      let files: PickedFile[] | null;
      try {
        files = await pickDocuments();
      } catch {
        if (alive.current) fail(DOCUMENT_UNREAD);
        return;
      } finally {
        picking.current = false;
      }
      if (files !== null) addFiles(files, others());
    },
    [addFiles, fail],
  );

  const remove = useCallback(
    (key: number, place: number) => {
      setNotice(null);
      if (!current.current.some((item) => item.key === key)) return;
      for (const item of uploads.current) if (item.key === key) item.controller.abort();
      uploads.current = uploads.current.filter((item) => item.key !== key);
      update(current.current.filter((item) => item.key !== key));
      announcePolitely(`Document ${String(place)} retiré`);
    },
    [update],
  );

  /** The documents the server took, in order. */
  const ready = documents.flatMap(({ document }) => (document === null ? [] : [document]));

  /** The message took the documents: the draft empties. */
  const handOver = useCallback(() => {
    update([]);
    setNotice(null);
  }, [update]);

  return {
    documents,
    ready,
    /** Every document is on the server: the message may leave. */
    allReady: ready.length === documents.length,
    /** How many documents the draft holds now, for the other attachments' places. */
    count: useCallback(() => current.current.length, []),
    notice,
    clearNotice: useCallback(() => {
      setNotice(null);
    }, []),
    pick,
    addFiles,
    remove,
    handOver,
  };
}
