import { open, test } from "nsh/test";

test("renders unified shell, opens settings, and checks update channels", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800 });
  await app.waitFor("Welcome to Navidog");

  // Open Settings from toolbar button
  await app.press("label:Settings…");
  await app.waitFor("id:settings-dialog");
  await app.waitFor("Appearance");
  await app.waitFor("Accent Color");

  // Switch to Updates tab and verify Stable/Nightly channel controls
  await app.press("Updates");
  await app.waitFor("Release Channel");
  await app.press("Check Now");
  await app.waitFor("Auto-updates are disabled in development runs.");

  // Switch to About tab
  await app.press("About");
  await app.waitFor("Version 0.1.0 (Build 1)");

  // Close settings
  await app.press("Close");
});

test("opens command palette and switches theme and language", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800 });
  await app.waitFor("Welcome to Navidog");

  await app.press("label:Command Palette…");
  await app.waitFor("id:command-palette");
  await app.press("Switch Appearance to Dark");

  await app.press("label:Command Palette…");
  await app.waitFor("id:command-palette");
  await app.press("Switch Language to Simplified Chinese");
  await app.waitFor("欢迎使用 Navidog");
});

test("opens New Connection dialog and switches dialect tabs", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800 });
  await app.waitFor("Welcome to Navidog");

  await app.press("New Connection");
  await app.waitFor("PostgreSQL");
  await app.waitFor("Parse URI");
  await app.waitFor("SSL / TLS");
  await app.waitFor("SSH Tunnel");
  await app.press("SQLite");
  await app.waitFor("Database File");
  await app.press("Cancel");
});

test("opens SQL Query Workbench with editor, transactions, and result tabs", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800 });
  await app.waitFor("Welcome to Navidog");

  await app.press("New SQL Query");
  await app.waitFor("id:query-workbench");
  await app.waitFor("Run All");
  await app.waitFor("Messages");
  await app.waitFor("Explain");
  await app.waitFor("History");
  await app.waitFor("Snippets");
});
