/**
 * In-browser persistent key-value state backed by localStorage.
 */
export async function loadState<T>(key: string, defaultValue: T): Promise<T> {
  try {
    const raw = localStorage.getItem(`nnr_${key}`);
    if (raw === null) return defaultValue;
    return JSON.parse(raw) as T;
  } catch (err) {
    console.warn(`[Platform] Failed to load state for key "${key}":`, err);
    return defaultValue;
  }
}

export async function saveState<T>(key: string, value: T): Promise<void> {
  try {
    localStorage.setItem(`nnr_${key}`, JSON.stringify(value));
  } catch (err) {
    console.warn(`[Platform] Failed to save state for key "${key}":`, err);
  }
}
