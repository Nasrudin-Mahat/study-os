export type Theme = 'system' | 'light' | 'dark';

export const THEMES: Theme[] = ['system', 'light', 'dark'];

export function isTheme(value: unknown): value is Theme {
  return value === 'system' || value === 'light' || value === 'dark';
}

/**
 * Sets (or clears) the `data-theme` attribute the stylesheet keys off.
 * 'system' deliberately removes the attribute so the CSS falls through to
 * `prefers-color-scheme`.
 */
export function applyTheme(theme: Theme): void {
  if (theme === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', theme);
}

const STORAGE_KEY = 'studyos.theme';

/**
 * The chosen theme lives in the database, which is only readable after the
 * backend answers — long enough for a light-theme user to see a dark flash on
 * every launch. Mirroring the choice in localStorage lets the correct theme
 * apply on the very first paint, with the database staying authoritative.
 */
export function applyCachedTheme(): void {
  try {
    const cached = localStorage.getItem(STORAGE_KEY);
    if (isTheme(cached)) applyTheme(cached);
  } catch {
    /* localStorage unavailable — fall back to the default theme */
  }
}

export function cacheTheme(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* non-fatal: the database copy is still authoritative */
  }
}
