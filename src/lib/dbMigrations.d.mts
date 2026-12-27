import type Dexie from 'dexie';
import type { Transaction } from 'dexie';

export declare function migrateSprintDatabaseV1ToV2(transaction: Transaction): Promise<void>;
export declare function registerSprintDatabaseSchema(database: Dexie): void;
