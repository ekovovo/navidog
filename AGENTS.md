# Navidog Agent Guide

Navidog is a Navicat-style cross-platform database workbench built with **NSH** (TSX UI + Rust native extensions) and a Rust workspace for MySQL, MariaDB, PostgreSQL, and SQLite.

## Context Pointers

- **UI, macOS vibrancy, Liquid Glass, loading states, motion, tokens**: read `docs/DESIGN.md` before changing any screen, layout, color, or animation.
- **Project roadmap**: see `docs/ROADMAP.md`.
- **NSH pitfalls & workarounds learned in this repo**: see `docs/nsh-gotchas.md`.
- **NSH framework APIs, reactivity, components, packaging**: read `.agents/skills/nsh/SKILL.md` and `.agents/skills/nsh-design-guides/SKILL.md`.
- **Legacy GPUI behavior reference** (saved queries, half-turn refresh spin, table viewer ergonomics): inspect commit `5cff8f8~1` with `git show`.

## Architecture & Module Boundaries

- `crates/navidog-core`: config, connection groups, URI parser, single-key XChaCha20-Poly1305 credential vault (`MachineKey` / Argon2id `MasterPassword`), and GPUI-compatible local `.sql` query store (`<app_data_dir>/profiles/<conn>/<db>[/<schema>]/<name>.sql` with percent-encoded path segments and atomic writes).
- `crates/navidog-db`, `navidog-mysql`, `navidog-postgres`, `navidog-sqlite`, `navidog-schema`, `navidog-sql`: database drivers, schema diffing/rebuilds, dialect-aware SQL lexer/splitter/formatter/completion. Pure Rust, zero UI coupling.
- `ext/navidog-native`: NSH native bridge exposing Rust commands to JS. Mirror every exported method and type in `src/lib/native.ts`.
- `ext/navidog-data-table`: custom Rust virtualized data grid (multi-cell/row selection, multi-column sort badges, TSV/CSV/SQL/JSON clipboard, inline cell editing). Active inline editors live in `cell_editor_overlay` **above** `hit_layer` so clicking inside an active editor moves the caret instead of firing `onBlur`.
- `src/components/`: single styled wrapper layer over `nsh/base` (`Button`, `DataGrid`, `CodeEditor`, `Spinner`, `RefreshButton`, `ModalDialog`, etc.). Features under `src/features/` import UI primitives from `src/components/`. Keep feature files cohesive and modular (<450 lines).
- `src/stores/`: reactive signals for connections/objects/saved queries (`connections.ts`), tabs/dialogs/status (`workspace.ts`), and persisted settings (`settings.ts`).

## NSH & macOS Gotchas

- **Prevent reactive effect cycles**: keep completion caches, expanded-tracking sets, and fetched-scope caches in plain JS `Map`/`Set`/objects instead of signals mutated inside an `effect()` that also reads them. Guard `updateWorkspaceTab` and `statusInfo.update` against no-op writes.
- **Keep `NSVisualEffectView` uncovered**: window roots, sidebars, inspectors, settings rails, and popovers stay `bg-transparent` with `macos={{ backdrop }}`; reserve opaque `bg-background` for center document canvases. Single-panel sidebars sit directly in `<ResizablePanelGroup>` (never inside a single-tab `DockArea`).
- **Native secondary windows**: Settings (`id="settings"`) and Connection Editor (`id="connection-editor"`) render as `<Window kind="dialog">` rather than in-window overlays. New connections always open on the 2-step engine picker (`DialectPickerStep`); editing opens directly on the engine form.
- **`AnimatedValue` & loading primitives**: reset animated values with `.set(0)` (there is no `.setValue`). Use `<Spinner />` and `<RefreshButton />` (minimum `400ms` half-turn at `800ms/turn`, visually enabled while spinning to avoid disabled opacity fade). Keep data grid rows visible while reloading (`editable={canEdit && !loading}`).
- **SQL highlighting & completion**: `nsh/base` `<Editor>` supports built-in highlighting and app-supplied `decorations` (`EditorToken`) + `completion` (`onCompletionRequest` → `presentCompletions`). Use `navidog-sql` via `nativeApi` for dialect-accurate SQL tokenization and completions.
- **Drag & drop / pointer gestures**: check `.nsh/types/nsh/` before assuming DOM drag APIs—NSH uses `pan` / `onMouseEnter` / `onMouseMove` / `onMouseUp` rather than HTML5 `draggable`.
- **i18n**: every user-visible string belongs in both `locales/en.yml` and `locales/zh-CN.yml`. Note that headless `nsh test` runs in `en`, while `nsh test --target macos` inherits the host OS locale.
- **macOS test runner boundary**: `--target macos` test files run in the driver process and cannot import `navidog-native` directly; drive UI flows through `open("./App.tsx")`.

## Changelog

User-visible changes get one English bullet under `## Unreleased` in `docs/CHANGELOG.md`. `scripts/release.sh <version>` moves that section under the new version, commits `docs/CHANGELOG.md`, and tags `v<version>`. Nightly update notes come from commits since the previous nightly; CI writes them.

## CI & Packaging Rules

- `nsh.dev/install.sh` pins versions via environment variable `NSH_VERSION="v0.8.1"` (never a `--version` CLI flag). Windows runners install via `irm https://nsh.dev/install.ps1 | iex`.
- Linux jobs building `navidog-core` / `keyring` / `libdbus-sys` require `libdbus-1-dev pkg-config`.

## Verification & Commit Rules

- Run the full check before concluding substantive work:
  ```bash
  cargo test --workspace && nsh check && nsh test App.test.tsx && nsh build
  ```
- For visual or macOS-specific changes, verify on real macOS with `nsh test --target macos` and inspect captured screenshots before removing throwaway test files.
- Write all code comments in English and commit with English Conventional Commits (`feat(scope): ...`, `fix(scope): ...`, `docs: ...`, `refactor(scope): ...`, `ci: ...`).
