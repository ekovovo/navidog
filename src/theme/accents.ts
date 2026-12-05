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
      primary: "#007AFF",
      primaryForeground: "#FFFFFF",
      ring: "rgba(0, 122, 255, 0.35)",
      selection: "#D9EBFF",
      selectionBorder: "#007AFF",
    },
    dark: {
      primary: "#0A84FF",
      primaryForeground: "#FFFFFF",
      ring: "rgba(10, 132, 255, 0.45)",
      selection: "#1C3B63",
      selectionBorder: "#0A84FF",
    },
    swatch: "#007AFF",
  },
  indigo: {
    light: {
      primary: "#5856D6",
      primaryForeground: "#FFFFFF",
      ring: "rgba(88, 86, 214, 0.35)",
      selection: "#E4E3FA",
      selectionBorder: "#5856D6",
    },
    dark: {
      primary: "#5E5CE6",
      primaryForeground: "#FFFFFF",
      ring: "rgba(94, 92, 230, 0.45)",
      selection: "#262558",
      selectionBorder: "#5E5CE6",
    },
    swatch: "#5856D6",
  },
  graphite: {
    light: {
      primary: "#1C1C1E",
      primaryForeground: "#FFFFFF",
      ring: "rgba(28, 28, 30, 0.3)",
      selection: "#E5E5EA",
      selectionBorder: "#636366",
    },
    dark: {
      primary: "#E6E6E9",
      primaryForeground: "#171719",
      ring: "rgba(230, 230, 233, 0.35)",
      selection: "#343438",
      selectionBorder: "#8E8E93",
    },
    swatch: "#636366",
  },
  emerald: {
    light: {
      primary: "#138A5A",
      primaryForeground: "#FFFFFF",
      ring: "rgba(19, 138, 90, 0.35)",
      selection: "#D5F5E7",
      selectionBorder: "#138A5A",
    },
    dark: {
      primary: "#30D158",
      primaryForeground: "#0B2915",
      ring: "rgba(48, 209, 88, 0.4)",
      selection: "#133A25",
      selectionBorder: "#30D158",
    },
    swatch: "#138A5A",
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
