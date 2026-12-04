export type StudioTheme = 'dark' | 'light';

const THEME_STORAGE_KEY = 'obsidian-studio-theme';
const listeners = new Set<(theme: StudioTheme) => void>();

export function getTheme(): StudioTheme {
  const saved = localStorage.getItem(THEME_STORAGE_KEY);
  if (saved === 'light' || saved === 'dark') return saved;
  return 'dark';
}

export function setTheme(theme: StudioTheme): void {
  localStorage.setItem(THEME_STORAGE_KEY, theme);
  document.documentElement.setAttribute('data-theme', theme);
  listeners.forEach((cb) => cb(theme));
}

export function toggleTheme(): StudioTheme {
  const next: StudioTheme = getTheme() === 'dark' ? 'light' : 'dark';
  setTheme(next);
  return next;
}

export function initTheme(): StudioTheme {
  const theme = getTheme();
  document.documentElement.setAttribute('data-theme', theme);
  return theme;
}

export function onThemeChange(cb: (theme: StudioTheme) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
