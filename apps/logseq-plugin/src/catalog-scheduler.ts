/** Read-side work only: preserve result order, leave room for input and always
 * recheck the graph lease after yielding. A microtask alone cannot paint. */
export async function yieldCatalog(check: () => void) {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  if (scheduler?.yield) await scheduler.yield();
  else await new Promise<void>(resolve => setTimeout(resolve, 0));
  check();
}

export async function catalogSlices<T>(
  values: readonly T[], check: () => void, visit: (value: T, index: number) => void,
) {
  check();
  let started = performance.now();
  for (let i = 0; i < values.length; i++) {
    visit(values[i]!, i);
    if ((i & 15) === 15 && performance.now() - started >= 4 && i + 1 < values.length) {
      await yieldCatalog(check);
      started = performance.now();
    }
  }
  check();
}

/** Small waves, not Promise.all over an entire graph. Every outstanding
 * operation belongs to this wave; a rejection starts no more IPC. */
export async function catalogReads<T, R>(
  values: readonly T[], check: () => void, read: (value: T) => Promise<R>,
) {
  const result: R[] = [];
  let started = performance.now();
  for (let i = 0; i < values.length; i += 6) {
    check();
    result.push(...await Promise.all(values.slice(i, i + 6).map(read)));
    check();
    if (performance.now() - started >= 4 && i + 6 < values.length) {
      await yieldCatalog(check);
      started = performance.now();
    }
  }
  return result;
}
