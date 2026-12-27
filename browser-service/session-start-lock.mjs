/** Serializes concurrent browser starts per authenticated user. */
export function createUserStartGate() {
  const pending = new Map();
  return function run(userId, start) {
    if (pending.has(userId)) return pending.get(userId);
    const task = Promise.resolve().then(start);
    pending.set(userId, task);
    return task.finally(() => {
      if (pending.get(userId) === task) pending.delete(userId);
    });
  };
}
