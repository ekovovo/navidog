import { cleanup, signal } from "nsh";

/**
 * Creates a pair of signals for search inputs: `value` updates immediately for
 * responsive typing, while `debounced` updates after `delayMs` (or immediately on clear).
 */
export function createDebouncedSearch(delayMs = 100) {
  const value = signal("");
  const debounced = signal("");
  let timer: ReturnType<typeof setTimeout> | null = null;

  const set = (next: string) => {
    value.set(next);
    if (timer) clearTimeout(timer);
    if (next.trim() === "") {
      timer = null;
      debounced.set("");
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      debounced.set(next);
    }, delayMs);
  };

  cleanup(() => {
    if (timer) clearTimeout(timer);
  });

  return { value, debounced, set };
}
