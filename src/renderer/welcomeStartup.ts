import { isLiveSavePreset } from './hooks/useLiveSave';
import type { Preset } from '../shared/presentation';

export const WELCOME_ON_START_KEY = 'welcome-on-start';

/** Shown on every launch unless the user turned it off; never in automated tour runs. */
export function shouldShowWelcome(): boolean {
  if (import.meta.env.VITE_TOUR_E2E === '1' || navigator.webdriver) return false;
  try { return localStorage.getItem(WELCOME_ON_START_KEY) !== '0'; } catch { return true; }
}

/** The presentation worked on last: the newest autosave, else the newest saved one. */
export function latestPreset(presets: Preset[]): Preset | null {
  const byDate = [...presets].sort((a, b) => b.createdAt - a.createdAt);
  return byDate.find(p => isLiveSavePreset(p.name)) ?? byDate[0] ?? null;
}
