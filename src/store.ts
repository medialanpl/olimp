import { SqliteDatabase } from "./db/sqlite.ts";

export type * from "./db/database.ts";

// The only database is SQLite; code outside src/db/ names it Store.
export type Store = SqliteDatabase;

export const Store = {
    // The SQLite database `olimp.db` in `home`, migrated.
    open(home: string): Promise<Store> {
        return SqliteDatabase.open(home);
    },
};
