# NSH Pitfalls & Gotchas (Navidog Notes)

A practical log of Native Shell (`nsh` v0.8.x) pitfalls encountered while building and migrating Navidog, together with the verified workarounds.

---

## 1. Never Pass `pl-*` / `pr-*` / `px-*` / `p-*` Directly on `<TitleBar>`

**Symptom**: On Windows (and Linux/GTK) with `titleBar: { style: "hidden" }`, toolbar buttons on the right side overlap the native Minimize / Maximize / Close caption buttons.

**Cause**: `nsh/base`'s `<TitleBar>` automatically reserves OS window-control insets via reactive `.pl(insets.0)` (macOS traffic lights on the left) and `.pr(insets.1)` (Windows/GTK caption buttons on the right, ~138 pt). Passing `pr-3` or `px-*` in `class` on `<TitleBar>` **overwrites** `.pr(insets.1)` with a fixed value (12 pt), which goes unnoticed on macOS (where `insets.1 == 0`) but breaks Windows/Linux immediately.

**Fix**: Keep `<TitleBar>` free of all padding classes (`p-*`, `px-*`, `pl-*`, `pr-*`) and apply inner spacing on its child views (`pl-1` on macOS / `pl-3` on non-macOS on the leading cluster, `mr-3` on the trailing cluster).

```tsx
// Bad: overwrites Windows/GTK right caption-button inset
<WindowTitleBar class="h-12 flex-row items-center justify-between pr-3">

// Good: preserves both left (macOS) and right (Windows/GTK) native insets
<WindowTitleBar class="min-h-12 flex-row items-center justify-between">
  <View class={`h-8 shrink-0 flex-row items-center gap-2 ${isMac ? "pl-1" : "pl-3"}`}>...</View>
  <View class="mr-3 h-8 shrink-0 flex-row items-center ...">...</View>
</WindowTitleBar>
```

---

## 2. Never Read JSX Element Props Inside `<If when={props.foo}>`

**Symptom**: Buttons passed via a JSX prop (e.g. `action={<View><Button ... /></View>}` or `footer={<Button ... />}`) appear on screen, yet clicking them does nothing or mounts broken/orphan native views.

**Cause**: NSH compiles JSX element props into lazy getters (`get action() { return ... }`). Writing `<If when={props.action}>{(a) => a()}</If>` compiles to `cond(() => props.action, ...)`, which evaluates `props.action` **twice** (once inside `cond`'s memo, creating an unmounted orphan native view tree, and again when inserting the branch).

**Fix**: Check property presence with `"action" in props` (which does **not** invoke the getter) and read `{props.action}` **once** where it mounts:

```tsx
// Bad: double-evaluates the JSX prop getter
<If when={props.action}>{(action) => <View class="mt-1">{action()}</View>}</If>

// Good: checks key presence without invoking getter, evaluates once on mount
{"action" in props && <View class="mt-1">{props.action}</View>}
```

---

## 3. Avoid Reactive Effect Cycles & No-Op Signal Writes

**Symptom**: UI freezes, infinite re-renders, or excessive layout churn when opening a tab or typing in an editor.

**Cause**: Reading and mutating the same signal inside an `effect()` (for example, tracking fetched scopes, expanded tree nodes, or completion caches in signals) creates an immediate feedback loop.

**Fix**:
- Keep non-visual caches (completion caches, fetched-scope sets, debounce timers) in plain JS `Map` / `Set` / module-scoped variables instead of reactive signals.
- Guard store helpers (`updateWorkspaceTab`, `statusInfo.update`, etc.) against no-op writes that return a fresh object reference when nothing changed.

---

## 4. Keep macOS `NSVisualEffectView` Backdrops Uncovered

**Symptom**: Vibrancy/translucency disappears and turns into a flat opaque gray panel on macOS.

**Cause**: Any opaque background class (like `bg-sidebar` or `bg-background`) on a window root, sidebar, inspector, settings rail, or popover paints over the underlying `NSVisualEffectView`.

**Fix**:
- On macOS, keep window roots, sidebars, inspectors, settings rails, and popovers `bg-transparent` with `macos={{ backdrop: { material, blending, state } }}`.
- Reserve opaque `bg-background` strictly for center document canvases.
- Mount single-panel sidebars directly inside `<ResizablePanelGroup>`, never inside a single-tab `<DockArea>` (which also adds a redundant dock tab header).

---

## 5. Custom Rust Data Table Overlay Layering (`ext/navidog-data-table`)

**Symptom**: Clicking inside an active inline cell editor immediately fires `onBlur` and closes the editor instead of moving the text caret.

**Cause**: Putting the inline editor behind the table's pointer `hit_layer` lets the grid intercept pointer-down events before the text input receives them.

**Fix**: Render active inline editors in a dedicated `cell_editor_overlay` layer positioned **above** `hit_layer`.

---

## 6. `DockArea` Split `sizes` Must Match `children.length`

**Symptom**: Closing the last tab in a split pane leaves the workspace unresponsive or causes `DockArea` to reject the layout update.

**Cause**: Filtering out an empty `tabs` child from a `DockNode::Split` while keeping `...node` leaves a stale `sizes` array whose length no longer matches `children.length`.

**Fix**: Strip `sizes` whenever `children.length` changes during tree pruning (`removePanelFromCenter`).

---

## 6b. Always Set `compact={false}` on Desktop `<DockArea>` (`DockWorkspace`)

**Symptom**: After quitting and reopening on macOS, buttons inside restored center tabs (such as `Connect` and `Close Tab` in `ConnectedTabGate`, or toolbar buttons in `QueryWorkbench`) render normally but do not respond to clicks until the tab content unmounts and remounts.

**Cause**: `nsh/base`'s `<DockArea>` automatically switches between `compact_view` and `regular_view` at `COMPACT_WIDTH = 600pt` of its own width. When the initial viewport / startup window layout briefly lays out the center pane narrower than 600pt before settling to `defaultSize` (or when toggling sidebars/resizing across 600pt), `<DockArea>` tears down `compact_view` and reparents existing `renderPanel` holders into `regular_view`, which drops AppKit press events on already-mounted buttons inside those holders.

**Fix**: Pass `compact={own.compact ?? false}` on `<DockWorkspace>` (`src/components/DockWorkspace.tsx`) since Navidog is a desktop workbench whose sidebars live in `<ResizablePanelGroup>` rather than `<DockArea>` docks.

---

## 7. `AnimatedValue` API & Loading Ergonomics

- Reset `AnimatedValue` with `.set(0)` — there is **no** `.setValue(...)` method in NSH.
- Avoid putting `disabled` on `<RefreshButton />` while spinning if you don't want the button to fade to disabled opacity; guard double-clicks in the handler and animate a minimum 400 ms half-turn (`800 ms/turn`).
- Keep existing rows visible in `DataGrid` while reloading (`editable={canEdit && !loading}`) rather than replacing the grid with a full-page spinner.

---

## 8. Pointer Gestures, Drag & Drop, and Editor Completions

- NSH is not a browser DOM: there is no HTML5 `draggable` / `onDragStart`. Inspect `.nsh/types/nsh/` and use NSH's native `pan` / `onMouseEnter` / `onMouseMove` / `onMouseUp` handlers.
- `<Editor>` from `nsh/base` supports custom `decorations` (`EditorToken`) and `completion` (`onCompletionRequest` → `presentCompletions`), which can be backed directly by Rust via `navidog-native`.

---

## 9. Testing & Locale Differences

- **Headless vs real macOS locale**: `nsh test` (headless) always runs in `en`, whereas `nsh test --target macos` inherits the host OS locale (e.g. `zh-CN`). Assert against `testID` (`id:...`) or locale-agnostic checks in cross-target tests.
- **Driver process boundary**: `--target macos` test files execute in the test driver process and cannot import `navidog-native` directly; exercise native code through `open("./App.tsx")` and UI interactions.
- **Persistent storage isolation**: Tests running against the real app on `--target macos` share the user's on-disk app data directory unless isolated; prefer seeding in-memory `open("./App.tsx", { storage: { ... } })` over creating real connections on disk.
- **`CARGO_TARGET_DIR`**: If a sandbox or shell sets a custom `CARGO_TARGET_DIR` without write permissions (e.g. for `libsqlite3-sys` build scripts), run `unset CARGO_TARGET_DIR` before invoking `cargo` or `nsh`.

---

## 10. CI, Packaging & Auto-Updater

- **Pinning `nsh` CLI version**: `https://nsh.dev/install.sh` reads the `NSH_VERSION` environment variable (e.g. `NSH_VERSION="v0.8.1"`), **not** a `--version` CLI flag. On Windows, install with `irm https://nsh.dev/install.ps1 | iex`.
- **Linux dependencies**: Building `navidog-core` / `keyring` / `libdbus-sys` alongside GTK4 requires `libgtk-4-dev libglib2.0-dev libdbus-1-dev pkg-config`.
- **App icon**: Set `"icon": "assets/icon.png"` (`1024×1024` square PNG) in `nsh.json`. `nsh package` automatically generates `AppIcon.icns` + `CFBundleIconFile` on macOS, `.ico` on Windows, and hicolor PNGs on Linux.
- **`nsh update-manifest` archive naming**: `nsh update-manifest` derives `<os>-<arch>` platform keys by stripping `<name>-<nsh.json.version>-` from archive filenames. For nightly or tag builds whose `--app-version` differs from `nsh.json`, stamp `version` (and `build`) into `nsh.json` in the publish job before running `nsh update-manifest`, and pass **only** `.tar.gz`/`.zip` update archives (not `.dmg` or `.exe` installers) to `nsh update-manifest`.
