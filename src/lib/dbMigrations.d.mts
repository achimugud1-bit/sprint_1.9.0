import type Dexie from 'dexie';

interface MigrationTable<T = unknown> {
  toArray(): Promise<T[]>;
  get(key: string): Promise<T | undefined>;
  update(key: string, changes: Partial<T>): Promise<number>;
}

interface MigrationTransaction {
  table<T = unknown>(name: string): MigrationTable<T>;
}

export declare function migrateSprintDatabaseV1ToV2(transaction: MigrationTransaction): Promise<void>;
export declare function registerSprintDatabaseSchema(database: Dexie): void;
