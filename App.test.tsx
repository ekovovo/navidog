import { open, test } from "nsh/test";
import { createSqlHighlighter } from "./src/lib/sqlHighlight";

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

test("opens Navicat 2-step New Connection wizard in native secondary window", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("Welcome to Navidog");

  await app.press("New Connection");
  await app.waitUntil(() => app.windowIds().includes("connection-editor"));

  // Step 1: pick database engine card (no form tabs yet)
  await app.waitFor("PostgreSQL");
  await app.waitFor("MySQL");
  await app.waitFor("MariaDB");
  await app.waitFor("SQLite");
  await app.waitFor("Next");

  // Select SQLite -> Next -> Step 2 shows SQLite file form without SSL/SSH tabs
  await app.press("SQLite");
  await app.press("Next");
  await app.waitFor("Database File");
  await app.waitFor("Back");

  // Back -> select PostgreSQL -> Next -> Step 2 shows URI / SSL / SSH tabs
  await app.press("Back");
  await app.press("PostgreSQL");
  await app.press("Next");
  await app.waitFor("Parse URI");
  await app.waitFor("SSL / TLS");
  await app.waitFor("SSH Tunnel");

  await app.press("Cancel");
  await app.waitUntil(() => !app.windowIds().includes("connection-editor"));
});

test("opens SQL Query Workbench and supports saving local .sql query files", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 800, platform: "macos" });
  await app.waitFor("Welcome to Navidog");

  // Click the single unified toolbar New Query button (must not freeze/throw infinite loop)
  await app.press("New Query");
  await app.waitFor("id:query-workbench");
  await app.waitFor("Run All");
  await app.waitFor("Save");
  await app.waitFor("Save As...");
  await app.waitFor("Messages");
  await app.waitFor("Explain");
  await app.waitFor("History");
  await app.waitFor("Snippets");

  // Opening Save dialog on an untitled query prompts for the `.sql` file name
  await app.press("Save");
  await app.waitFor("Save Query");
  await app.waitFor("Query Name");
  await app.press("Cancel");

  // Clicking the tab title's × close button closes the tab cleanly
  await app.press("label:Close Tab");
  await app.waitUntil(() => app.layout("id:query-workbench") === null);
});

test("closes restored disconnected tab from EmptyState action button", async () => {
  const restoredTabId = "table:missing-conn:main:orders";
  const persistedWorkspace = JSON.stringify({
    layout: {
      center: {
        type: "tabs",
        id: 2,
        panels: ["__objects__", restoredTabId],
        activeIndex: 1,
      },
    },
    tabs: {
      [restoredTabId]: {
        id: restoredTabId,
        kind: "table",
        title: "orders",
        connectionId: "missing-conn",
        database: "main",
        objectName: "orders",
      },
    },
    activeTabId: restoredTabId,
  });

  const app = await open("./App.tsx", {
    width: 1280,
    height: 800,
    platform: "macos",
    storage: { "navidog.workspace.v1": persistedWorkspace },
  });

  await app.waitFor("Connection not found");
  await app.press("id:disconnected-tab-close");
  await app.waitFor("Welcome to Navidog");
  assert(!app.texts().includes("orders"), "expected disconnected orders tab to be closed");
});

test("restored disconnected tab stays interactive across startup window sizing", async () => {
  const restoredTabId = "table:missing-conn:main:invoices";
  const persistedWorkspace = JSON.stringify({
    layout: {
      center: {
        type: "split",
        id: 1,
        axis: "horizontal",
        children: [{ type: "tabs", id: 2, panels: ["__objects__", restoredTabId], activeIndex: 1 }],
      },
    },
    tabs: {
      [restoredTabId]: {
        id: restoredTabId,
        kind: "table",
        title: "invoices",
        connectionId: "missing-conn",
        database: "main",
        objectName: "invoices",
      },
    },
    activeTabId: restoredTabId,
  });

  // Start narrower than 1118pt (where center < 600pt would otherwise flip DockArea compact mode
  // before Window.defaultSize applies on macOS and drop button presses on reparented panels).
  const app = await open("./App.tsx", {
    width: 1000,
    height: 700,
    platform: "macos",
    storage: { "navidog.workspace.v1": persistedWorkspace },
  });

  await app.waitFor("id:disconnected-tab-close");
  await app.press("id:disconnected-tab-close");
  await app.waitUntil(() => app.layout("id:disconnected-tab-close") === null);
  assert(!app.texts().includes("invoices"), "expected restored invoices tab to close");
});

test("incremental SQL highlighter matches full lexing across edits and multiline comments", () => {
  const hl = createSqlHighlighter();
  const base = "SELECT id, COUNT(*) FROM users\nWHERE status = 'active'\nORDER BY id DESC;";
  const first = hl(base);
  assert(hl(base) === first, "identical text should return cached decoration array");

  const freshLex = (text: string) => createSqlHighlighter()(text);

  const editedLine = "SELECT id, SUM(total) FROM users\nWHERE status = 'active'\nORDER BY id DESC;";
  const incEdit = hl(editedLine);
  const freshEdit = freshLex(editedLine);
  assert(
    JSON.stringify(incEdit) === JSON.stringify(freshEdit),
    "single-line incremental highlight must match full lexing",
  );

  const multilineComment = "/* start\nSELECT id FROM users\nend */\nSELECT 1;";
  const incComment = hl(multilineComment);
  const freshComment = freshLex(multilineComment);
  assert(
    JSON.stringify(incComment) === JSON.stringify(freshComment),
    "multiline block comment highlight must match full lexing",
  );

  // Opening an unclosed block comment must propagate state into previously cached suffix lines.
  const closedThenOpen = "/* start\nend */\nSELECT 1;";
  hl(closedThenOpen);
  const unclosedBlock = "/* start\nend\nSELECT 1;";
  assert(
    JSON.stringify(hl(unclosedBlock)) === JSON.stringify(freshLex(unclosedBlock)),
    "multiline state transition into suffix must match full lexing",
  );

  // Inserting and deleting lines before an unchanged suffix must shift decoration line coordinates.
  const withInsertedLine = "SELECT 1;\nSELECT 2;\nWHERE active = 1;";
  hl(withInsertedLine);
  const afterInsert = "SELECT 1;\n-- added\nSELECT 2;\nWHERE active = 1;";
  assert(
    JSON.stringify(hl(afterInsert)) === JSON.stringify(freshLex(afterInsert)),
    "inserted line before unchanged suffix must shift decoration coordinates",
  );
  const afterDelete = "SELECT 1;\nWHERE active = 1;";
  assert(
    JSON.stringify(hl(afterDelete)) === JSON.stringify(freshLex(afterDelete)),
    "deleted line before unchanged suffix must shift decoration coordinates",
  );
});
