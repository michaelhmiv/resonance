import * as SQLite from 'expo-sqlite';

import { runMigrations, MigrationResult } from './migrations';
import { startBackgroundLibraryBootstrap } from './libraryLoader';

/**
 * The single named database file backing everything offline-first.
 * All SQL access goes through this one connection.
 */
export const DATABASE_NAME = 'resonance.db';

export type DatabaseConnection = SQLite.SQLiteDatabase;

let connection: DatabaseConnection | null = null;
let openingPromise: Promise<DatabaseConnection> | null = null;

/**
 * Opens the database (creating the file on first launch), runs all pending
 * migrations, and kicks off resumable background library seeding so first
 * paint is never blocked on 62k Scripture rows. Safe to call concurrently.
 */
export async function openDatabase(): Promise<DatabaseConnection> {
  if (connection) {
    return connection;
  }
  if (openingPromise) {
    return openingPromise;
  }

  openingPromise = (async () => {
    const db = await SQLite.openDatabaseAsync(DATABASE_NAME);
    // Foreign keys on so ON DELETE CASCADE cascades cleanly; WAL + busy_timeout
    // prevent SQLITE_BUSY collisions between live typing, background embeddings,
    // folder sync, and automatic backups while improving crash recovery.
    await db.execAsync(`
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA temp_store = MEMORY;
    `);

    const result: MigrationResult = await runMigrations(db);
    if (result.applied.length > 0) {
      // eslint-disable-next-line no-console
      console.log(
        `[db] schema migrated ${result.fromVersion} → ${result.toVersion} ` +
          `(applied: ${result.applied.join(', ')})`
      );
    }

    connection = db;
    // Kick off non-blocking resumable Scripture bootstrap in the background.
    // Queries in MobileDataLayer await `waitForLibrarySeed()` if not yet ready.
    void startBackgroundLibraryBootstrap(db);
    return db;
  })();

  try {
    return await openingPromise;
  } finally {
    openingPromise = null;
  }
}

/** Returns the live connection, or null before `openDatabase` resolves. */
export function getDatabase(): DatabaseConnection | null {
  return connection;
}

/** Closes the connection (primarily for tests / app teardown). */
export async function closeDatabase(): Promise<void> {
  if (connection) {
    await connection.closeAsync();
    connection = null;
  }
}
