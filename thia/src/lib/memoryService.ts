// Decides which memory scope this reply may use. Only this file depends on the cloud session.
import { getCloudSyncContext } from './supabase';
import { DEVICE_SCOPE, MemoryError, readStore, recordTaskState, writeStore, type TaskState } from './memory';

/**
 * A signed-in user's scope, or the device scope when no account is signed in. If the session cannot be checked,
 * memory is unavailable: it is never guessed, so one person's memory cannot be read or written as another's.
 */
export async function resolveMemoryScope(): Promise<string> {
  try {
    const context = await getCloudSyncContext();
    return context ? context.scope : DEVICE_SCOPE;
  } catch {
    throw new MemoryError('unavailable', 'Memory is unavailable right now because your sign-in could not be checked. Try again in a moment.');
  }
}

/**
 * Update the memory record of a plan the user changed in the chat (approved, rejected, stopped). It only updates a
 * record that already exists; it never creates one, so a private chat cannot add memory this way.
 */
export async function updateTaskMemory(planId: string, chatId: string, goal: string, state: TaskState, remaining: string[]): Promise<'saved' | 'skipped'> {
  const scope = await resolveMemoryScope();
  const current = readStore(scope);
  if (!current.items.some((i) => i.kind === 'task' && i.planId === planId)) return 'skipped';
  writeStore(scope, recordTaskState(current, { planId, chatId, goal, state, remaining }, Date.now()));
  return 'saved';
}
