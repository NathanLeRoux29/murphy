import { MAX_PHOTOS_PER_MESSAGE } from '@murphy/shared';
import { useCallback, useEffect, useRef, useState } from 'react';

import { deletePhotoFile, deletePickedCopy, type LocalPhoto } from '../photos/files';
import { pickFromGallery, takePhoto } from '../photos/picker';
import { CAMERA_DENIED, PHOTO_UNPREPARED } from '../photos/notices';
import { preparePhoto } from '../photos/prepare';
import { announcePolitely } from './announcePolitely';

/**
 * A photo of the draft: `photo` is `null` while it is being prepared, and `previewUri`, the file
 * picked, shows meanwhile.
 */
export interface DraftPhoto {
  key: number;
  photo: LocalPhoto | null;
  previewUri: string;
}

/** What went wrong with the last photo added: shown under the field until the next action. */
export type PhotoNotice = 'camera-denied' | 'unprepared' | null;

/** Where a photo is added from. */
export type PickSource = 'camera' | 'gallery';

/**
 * The photos of the message being written, before it is sent: each one picked or taken, prepared
 * (`preparePhoto`), then ready. The draft owns their files until `handOver`: a photo removed, or
 * left in the draft when the input bar goes, has its file deleted, even once its preparation
 * ends later.
 */
export function usePhotoDraft() {
  const [photos, setPhotos] = useState<readonly DraftPhoto[]>([]);
  const [notice, setNotice] = useState<PhotoNotice>(null);
  // Mirrors `photos` for the work that ends after a render: picker, preparations, unmount.
  const current = useRef<readonly DraftPhoto[]>([]);
  const nextKey = useRef(0);
  // False once the input bar is gone: a picker that answers later is ignored.
  const alive = useRef(true);
  // A picker is open: another one would be refused by the system.
  const picking = useRef(false);

  const update = useCallback((next: readonly DraftPhoto[]) => {
    current.current = next;
    setPhotos(next);
  }, []);

  // The cleanup runs when the input bar unmounts: the screen leaves, or a conversation opens in its
  // place. A screen hidden but kept (React's Activity) would also run it, and lose its draft.
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const { photo } of current.current) if (photo !== null) deletePhotoFile(photo.uri);
      // A preparation that ends from now on finds its photo gone: its file is deleted.
      current.current = [];
    };
  }, []);

  const fail = useCallback((next: Exclude<PhotoNotice, null>) => {
    setNotice(next);
    announcePolitely(next === 'camera-denied' ? CAMERA_DENIED : PHOTO_UNPREPARED);
  }, []);

  /** Prepares the file picked; a photo removed meanwhile has its copy deleted. */
  const prepare = useCallback(
    (key: number, uri: string) => {
      preparePhoto(uri).then(
        (photo) => {
          const index = current.current.findIndex((item) => item.key === key);
          if (index === -1) {
            deletePhotoFile(photo.uri);
            return;
          }
          update(current.current.with(index, { key, photo, previewUri: uri }));
        },
        () => {
          const left = current.current.filter((item) => item.key !== key);
          if (left.length === current.current.length) return;
          update(left);
          fail('unprepared');
        },
      );
    },
    [fail, update],
  );

  const add = useCallback(
    async (source: PickSource) => {
      setNotice(null);
      const room = MAX_PHOTOS_PER_MESSAGE - current.current.length;
      if (room <= 0 || picking.current) return;
      picking.current = true;
      let result: Awaited<ReturnType<typeof takePhoto>>;
      try {
        result = source === 'camera' ? await takePhoto() : await pickFromGallery(room);
      } catch {
        if (alive.current) fail('unprepared');
        return;
      } finally {
        picking.current = false;
      }
      if (result.kind === 'denied' && alive.current) fail('camera-denied');
      if (result.kind !== 'picked') return;
      // The input bar gone, or no place left: the copies of the photos left out go.
      const kept = alive.current ? MAX_PHOTOS_PER_MESSAGE - current.current.length : 0;
      for (const uri of result.uris.slice(kept)) deletePickedCopy(uri);
      for (const uri of result.uris.slice(0, kept)) {
        const key = nextKey.current;
        nextKey.current += 1;
        update([...current.current, { key, photo: null, previewUri: uri }]);
        announcePolitely(
          `Photo ajoutée, ${String(current.current.length)} sur ${String(MAX_PHOTOS_PER_MESSAGE)}`,
        );
        prepare(key, uri);
      }
    },
    [fail, prepare, update],
  );

  const remove = useCallback(
    (key: number) => {
      setNotice(null);
      const index = current.current.findIndex((item) => item.key === key);
      const item = current.current[index];
      if (item === undefined) return;
      if (item.photo !== null) deletePhotoFile(item.photo.uri);
      update(current.current.filter((other) => other.key !== key));
      announcePolitely(`Photo ${String(index + 1)} retirée`);
    },
    [update],
  );

  /** The photos ready, in order. */
  const ready = photos.flatMap(({ photo }) => (photo === null ? [] : [photo]));

  /** The message took the photos: the draft empties without deleting their files. */
  const handOver = useCallback(() => {
    update([]);
    setNotice(null);
  }, [update]);

  return {
    photos,
    ready,
    /** Every photo is ready: the message may leave. */
    allReady: ready.length === photos.length,
    notice,
    clearNotice: useCallback(() => {
      setNotice(null);
    }, []),
    add,
    remove,
    handOver,
  };
}
