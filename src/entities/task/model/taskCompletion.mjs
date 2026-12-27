/** Pure constructor for a task-completion record. */
export function createTaskCompletion(taskId, done, now = Date.now()) {
  if (typeof taskId !== 'string' || taskId.trim().length === 0) {
    throw new TypeError('taskId must be a non-empty string');
  }
  if (typeof done !== 'boolean') throw new TypeError('done must be a boolean');
  if (!Number.isFinite(now) || now < 0) {
    throw new RangeError('now must be a non-negative finite timestamp');
  }
  return { taskId, done, doneAt: done ? now : null, updatedAt: now };
}
