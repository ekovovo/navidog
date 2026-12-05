import { appInfo, locale, openUrl, signal } from "nsh";
import {
  checkForUpdate,
  downloadUpdate,
  installAndRestart,
  installOnQuit,
  shellInfo,
  type AppUpdate,
} from "nsh/updater";
import { settings } from "./settings";

export type UpdateStatus =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "dev" }
  | { kind: "upToDate"; version: string }
  | { kind: "available"; update: AppUpdate }
  | { kind: "downloading"; update: AppUpdate; percent: number }
  | { kind: "ready"; update: AppUpdate }
  | { kind: "error"; message: string };

export const updateStatus = signal<UpdateStatus>({ kind: "idle" });

export function getAppVersionLabel(): { version: string; build: number } {
  const info = appInfo();
  const shell = shellInfo();
  return {
    version: shell.version ?? info.version ?? "0.1.0",
    build: shell.build ?? info.build ?? 1,
  };
}

export async function runUpdateCheck(quiet = false): Promise<void> {
  const info = appInfo();
  if (info.development) {
    if (!quiet) {
      updateStatus.set({ kind: "dev" });
    }
    return;
  }

  updateStatus.set({ kind: "checking" });
  const channel = settings().updateChannel === "nightly" ? "nightly" : null;
  try {
    const found = await checkForUpdate({
      channel,
      locale: locale(),
    });
    if (!found) {
      if (!quiet) {
        updateStatus.set({ kind: "upToDate", version: getAppVersionLabel().version });
      } else {
        updateStatus.set({ kind: "idle" });
      }
      return;
    }
    updateStatus.set({ kind: "available", update: found });
  } catch (err) {
    if (!quiet) {
      updateStatus.set({
        kind: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    } else {
      updateStatus.set({ kind: "idle" });
    }
  }
}

export async function downloadAvailableUpdate(): Promise<void> {
  const current = updateStatus();
  if (current.kind !== "available") return;
  const target = current.update;

  if (!target.canInstall) {
    await openUrl(target.url);
    return;
  }

  updateStatus.set({ kind: "downloading", update: target, percent: 0 });
  try {
    await downloadUpdate(({ received, total }) => {
      const pct = total && total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0;
      updateStatus.set({ kind: "downloading", update: target, percent: pct });
    });
    updateStatus.set({ kind: "ready", update: target });
  } catch (err) {
    updateStatus.set({
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function applyUpdateRestart(): Promise<void> {
  try {
    await installAndRestart();
  } catch (err) {
    updateStatus.set({
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function applyUpdateOnQuit(): Promise<void> {
  try {
    await installOnQuit();
  } catch (err) {
    updateStatus.set({
      kind: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
}
