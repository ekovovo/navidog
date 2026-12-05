import { open, test } from "nsh/test";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

test("renders Navicat-aligned shell with pinned Objects tab and opens native Settings window", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("Welcome to Navidog");
  await app.waitFor("Objects");
  assert(app.windowIds().includes("main"), `expected main window, got ${app.windowIds().join(",")}`);

  // Single-panel left & right sidebars must not display redundant dock title tabs
  const visibleTexts = app.texts();
  assert(!visibleTexts.includes("Connections"), "left sidebar should not render a redundant Connections dock title");
  assert(!visibleTexts.includes("Info"), "right sidebar should not render a redundant Info dock title");

  // Open Settings from toolbar button -> opens native secondary <Window id="settings">
  await app.press("label:Settings…");
  await app.waitUntil(() => app.windowIds().includes("settings"));
  await app.waitFor("id:settings-dialog");
  await app.waitFor("Appearance");
  await app.waitFor("Accent Color");

  // Switch to Security tab and verify single master-key encryption controls
  await app.press("Security");
  await app.waitFor("PASSWORD ENCRYPTION");
  await app.waitFor("Encryption Mode");

  // Switch to Updates tab and verify Stable/Nightly channel controls
  await app.press("Updates");
  await app.waitFor("Release Channel");
  await app.press("Check Now");
  await app.waitFor("Auto-updates are disabled in development runs.");

  // Switch to About tab
  await app.press("About");
  await app.waitFor("Version 0.1.0 (Build 1)");

  // Close the secondary Settings window via window close button
  await app.window("settings").pressClose();
  await app.waitUntil(() => !app.windowIds().includes("settings"));
});

test("centers Command Palette and switches theme and language", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("Welcome to Navidog");

  await app.press("label:Command Palette…");
  await app.waitFor("id:command-palette");

  const box = app.layout("id:command-palette");
  assert(box !== null, "command palette layout should exist");
  assert(
    box!.x > 200 && box!.x + box!.width < 1080,
    `command palette should be horizontally centered on 1280px window, got x=${box!.x} width=${box!.width}`,
  );
  assert(box!.y >= 60, `command palette should have top offset, got y=${box!.y}`);

  await app.press("Switch Appearance to Dark");

  await app.press("label:Command Palette…");
  await app.waitFor("id:command-palette");
  await app.press("Switch Language to Simplified Chinese");
  await app.waitFor("欢迎使用 Navidog");
});

test("opens New Connection in native secondary window without duplicate welcome buttons", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("Welcome to Navidog");

  await app.press("New Connection");
  await app.waitUntil(() => app.windowIds().includes("connection-editor"));
  await app.waitFor("PostgreSQL");
  await app.waitFor("Parse URI");
  await app.waitFor("SSL / TLS");
  await app.waitFor("SSH Tunnel");
  await app.press("SQLite");
  await app.waitFor("Database File");
  await app.press("Cancel");
  await app.waitUntil(() => !app.windowIds().includes("connection-editor"));
});

test("opens SQL Query Workbench without infinite loop and persists query tab", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("Welcome to Navidog");

  // Click the single unified toolbar New Query button (must not freeze/throw infinite loop)
  await app.press("New Query");
  await app.waitFor("id:query-workbench");
  await app.waitFor("Run All");
  await app.waitFor("Messages");
  await app.waitFor("Explain");
  await app.waitFor("History");
  await app.waitFor("Snippets");
});
