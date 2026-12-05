import { setColorScheme, setTheme, type Theme } from "nsh";
import baseTheme from "./theme.json";

export type AppearanceMode = "system" | "light" | "dark";
export type AccentPreset = "blue" | "indigo" | "graphite" | "emerald";

interface AccentPalette {
  light: {
    primary: string;
    primaryForeground: string;
    ring: string;
    selection: string;
    selectionBorder: string;
  };
  dark: {
    primary: string;
    primaryForeground: string;
    ring: string;
    selection: string;
    selectionBorder: string;
  };
  swatch: string;
}

export const ACCENT_PRESETS: Record<AccentPreset, AccentPalette> = {
  blue: {
    light: {
      primary: "#0A66FF",
      primaryForeground: "#FFFFFF",
      ring: "#0A66FF",
      selection: "#DBEAFE",
      selectionBorder: "#0A66FF",
    },
    dark: {
      primary: "#3B82F6",
      primaryForeground: "#FFFFFF",
      ring: "#3B82F6",
      selection: "#1E3A5F",
      selectionBorder: "#3B82F6",
    },
    swatch: "#0A66FF",
  },
  indigo: {
    light: {
      primary: "#4F46E5",
      primaryForeground: "#FFFFFF",
      ring: "#4F46E5",
      selection: "#E0E7FF",
      selectionBorder: "#4F46E5",
    },
    dark: {
      primary: "#6366F1",
      primaryForeground: "#FFFFFF",
      ring: "#6366F1",
      selection: "#26285A",
      selectionBorder: "#6366F1",
    },
    swatch: "#4F46E5",
  },
  graphite: {
    light: {
      primary: "#3F3F46",
      primaryForeground: "#FFFFFF",
      ring: "#52525B",
      selection: "#E4E4E7",
      selectionBorder: "#52525B",
    },
    dark: {
      primary: "#A1A1AA",
      primaryForeground: "#18181B",
      ring: "#A1A1AA",
      selection: "#2E3138",
      selectionBorder: "#A1A1AA",
    },
    swatch: "#52525B",
  },
  emerald: {
    light: {
      primary: "#059669",
      primaryForeground: "#FFFFFF",
      ring: "#059669",
      selection: "#D1FAE5",
      selectionBorder: "#059669",
    },
    dark: {
      primary: "#10B981",
      primaryForeground: "#052E16",
      ring: "#10B981",
      selection: "#123C2F",
      selectionBorder: "#10B981",
    },
    swatch: "#059669",
  },
};

export function buildThemeForAccent(accent: AccentPreset): Theme {
  const palette = ACCENT_PRESETS[accent];
  return {
    cssVars: {
      theme: { ...baseTheme.cssVars.theme },
      light: {
        ...baseTheme.cssVars.light,
        primary: palette.light.primary,
        "primary-foreground": palette.light.primaryForeground,
        ring: palette.light.ring,
        "sidebar-primary": palette.light.primary,
        "sidebar-primary-foreground": palette.light.primaryForeground,
        "sidebar-ring": palette.light.ring,
        selection: palette.light.selection,
        "selection-border": palette.light.selectionBorder,
      },
      dark: {
        ...baseTheme.cssVars.dark,
        primary: palette.dark.primary,
        "primary-foreground": palette.dark.primaryForeground,
        ring: palette.dark.ring,
        "sidebar-primary": palette.dark.primary,
        "sidebar-primary-foreground": palette.dark.primaryForeground,
        "sidebar-ring": palette.dark.ring,
        selection: palette.dark.selection,
        "selection-border": palette.dark.selectionBorder,
      },
    },
  };
}

export function applyAppearanceAndAccent(appearance: AppearanceMode, accent: AccentPreset): void {
  setColorScheme(appearance);
  setTheme(buildThemeForAccent(accent));
}
