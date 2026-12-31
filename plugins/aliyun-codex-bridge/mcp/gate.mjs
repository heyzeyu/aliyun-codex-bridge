// Only declared reads may wait. Transfer each slot directly to the oldest
// waiter so a burst cannot bypass the bound. Admission never invokes or retries work.
export function createGate({ capacity = 4, backlog = 16, waitMs = 8000 } = {}) {
  const waiting = new Map();
  let active = 0;
  function finish(id, admitted) {
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    clearTimeout(entry.timer);
    entry.resolve(admitted);
  }
  return {
    acquire(id, readOnly) {
      if (active < capacity) {
        active++;
        return true;
      }
      if (!readOnly || waiting.size >= backlog || waiting.has(id)) return false;
      return new Promise(resolve => {
        const timer = setTimeout(() => finish(id, false), waitMs);
        waiting.set(id, { timer, resolve });
      });
    },
    release() {
      if (waiting.size) finish(waiting.keys().next().value, true);
      else active--;
    },
    cancel(id) { finish(id, false); },
    close() { for (const id of waiting.keys()) finish(id, false); },
  };
}
