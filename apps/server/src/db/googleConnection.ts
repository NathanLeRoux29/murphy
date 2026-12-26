import { and, eq } from 'drizzle-orm';
import type { DrizzleDb } from './client';
import { googleConnection } from './schema';

/** The only row of the table. */
const ROW_ID = 1;

/** The connection to the owner's Google Calendar, as stored. */
interface GoogleConnection {
  refreshToken: string;
  /** The rights Google granted, space-separated. */
  scope: string;
  /** `expired` once Google refused the refresh token (`invalid_grant`). */
  state: 'connected' | 'expired';
  /** When the owner connected the calendar, in milliseconds since the epoch. */
  connectedAt: number;
  /** The address of the account, when Google verified it at the connection; `null` otherwise. */
  email: string | null;
}

export interface GoogleConnectionStore {
  /** The connection, or `undefined` when the calendar was never connected, or disconnected. */
  get(): GoogleConnection | undefined;
  /**
   * Stores a new connection, `connected` from now on: it replaces the former one, if any, its
   * address with it (`null` when not given).
   */
  save(connection: { refreshToken: string; scope: string; email?: string | null }): void;
  /**
   * Marks the connection `expired`, only while it still holds `refreshToken`, the token Google
   * refused: a new connection made meanwhile is left alone.
   */
  markExpired(refreshToken: string): void;
  /** Forgets the connection; nothing happens when there is none. */
  remove(): void;
  /**
   * Forgets the connection, only while it still holds `refreshToken`, the token just revoked: a
   * new connection made meanwhile is left alone.
   */
  removeIfToken(refreshToken: string): void;
}

/**
 * The store of the Google connection. A token replaced or removed goes through `afterErase`: it
 * stays neither in the file nor in the write-ahead log.
 */
export function createGoogleConnectionStore(
  db: DrizzleDb,
  now: () => number,
  afterErase: () => void,
): GoogleConnectionStore {
  return {
    get() {
      const row = db.select().from(googleConnection).where(eq(googleConnection.id, ROW_ID)).get();
      if (row === undefined) return undefined;
      const { refreshToken, scope, state, connectedAt, email } = row;
      return { refreshToken, scope, state, connectedAt, email };
    },
    save({ refreshToken, scope, email = null }) {
      const values = {
        refreshToken,
        scope,
        state: 'connected' as const,
        connectedAt: now(),
        email,
      };
      db.insert(googleConnection)
        .values({ id: ROW_ID, ...values })
        .onConflictDoUpdate({ target: googleConnection.id, set: values })
        .run();
      afterErase();
    },
    markExpired(refreshToken) {
      db.update(googleConnection)
        .set({ state: 'expired' })
        .where(
          and(eq(googleConnection.id, ROW_ID), eq(googleConnection.refreshToken, refreshToken)),
        )
        .run();
    },
    remove() {
      db.delete(googleConnection).where(eq(googleConnection.id, ROW_ID)).run();
      afterErase();
    },
    removeIfToken(refreshToken) {
      db.delete(googleConnection)
        .where(
          and(eq(googleConnection.id, ROW_ID), eq(googleConnection.refreshToken, refreshToken)),
        )
        .run();
      afterErase();
    },
  };
}
