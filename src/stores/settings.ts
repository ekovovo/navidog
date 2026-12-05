import { effect, signal, Storage } from "nsh";
import { setLocale } from "nsh/i18n";
import {
  applyAppearanceAndAccent,
  type AccentPreset,
  type AppearanceMode,
} from "../theme/accents";

export type LanguageMode = "system" | "en" | "zh-CN";
export type UpdateChannel = "stable" | "nightly";

export interface AppSettings {
  appearance: AppearanceMode;
  accent: AccentPreset;
  language: LanguageMode;
  pageSize: number;
  editorFontSize: number;
  gridFontSize: number;
  autoCommit: boolean;
  updateChannel: UpdateChannel;
  autoCheckUpdates: boolean;
}

const STORAGE_KEY = "navidog.settings.v1";

export const DEFAULT_SETTINGS: AppSettings = {
  appearance: "system",
  accent: "blue",
  language: "system",
  pageSize: 1000,
  editorFontSize: 12,
  gridFontSize: 12,
  autoCommit: true,
  updateChannel: "stable",
  autoCheckUpdates: true,
};

export const settings = signal<AppSettings>(DEFAULT_SETTINGS);
let hydrated = false;

export async function hydrateSettings(): Promise<void> {
  if (hydrated) return;
  hydrated = true;
  try {
    const raw = await Storage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AppSettings>;
      settings.set({ ...DEFAULT_SETTINGS, ...parsed });
    }
  } catch {
    // Keep defaults if storage is empty or malformed.
  }
}

export function updateSettings(patch: Partial<AppSettings>): void {
  settings.update((prev) => {
    const next = { ...prev, ...patch };
    void Storage.setItem(STORAGE_KEY, JSON.stringify(next));
    return next;
  });
}

let effectsBound = false;

/** Synchronizes appearance, accent theme, and i18n locale with settings signals. */
export function bindSettingsEffects(): void {
  if (effectsBound) return;
  effectsBound = true;
  effect(() => {
    const s = settings();
    applyAppearanceAndAccent(s.appearance, s.accent);
    setLocale(s.language === "system" ? null : s.language);
  });
}
