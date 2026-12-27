import { db, enqueue, type TaskCompletionRow } from '../../../../lib/db';
import { createTaskCompletion } from '../../../../entities/task/model/taskCompletion.mjs';

/** Reads task completion records from the existing production Dexie database. */
export function listTaskCompletions(): Promise<TaskCompletionRow[]> {
  return db.taskCompletion.toArray();
}

/** Persists a completion and its sync-outbox entry in one IndexedDB transaction. */
export async function setTaskCompletion(
  taskId: string,
  done: boolean,
  now = Date.now(),
): Promise<TaskCompletionRow> {
  const row = createTaskCompletion(taskId, done, now);
  await db.transaction('rw', db.taskCompletion, db.outbox, async () => {
    await db.taskCompletion.put(row);
    await enqueue('taskCompletion', 'upsert', taskId, row);
  });
  return row;
}
