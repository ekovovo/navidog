# Navidog Roadmap

This document tracks the concise 6-phase roadmap for the Native Shell (`nsh`) rewrite of Navidog. Phases 1 through 4 establish the complete core database workbench and are implemented in this release cycle; Phases 5 and 6 capture planned follow-ups.

## Phase 1: Design System, Shell, i18n, Auto-Updates, and CI (Current Scope)
- macOS-native restrained design system (`docs/DESIGN.md`, `src/theme/theme.json`, light/dark/system appearance, 4 accent presets, minimalist Navidog vector mark).
- Local shadcn-style `src/components/` wrapper library over `nsh/base`.
- Unified macOS title bar, `DockArea` free-docking/splitting workspace, native desktop menus, and Settings window.
- Keyboard-first framework: `Cmd/Ctrl+K` command palette, `Cmd/Ctrl+P` quick object switcher, centralized shortcut registry.
- Native `en` and `zh-CN` i18n via `nsh/i18n`.
- `nsh/updater` integration with Stable + Nightly channels (Ed25519 manifest signing) and GitHub Actions CI, Release (with zstd delta patches), and Nightly pipelines.

## Phase 2: Pure Rust Backend, Connections, and Object Navigation (Current Scope)
- UI-free Rust crates: `navidog-core` (JSON config, OS keyring credentials, URI parser, SQL history log), `navidog-db` (async traits, pooling, SSL/TLS, `russh` SSH tunnels), `navidog-sqlite`, `navidog-mysql`, `navidog-postgres`.
- Typed NSH bridge in `ext/navidog-native`.
- Connection Manager (dialect picker, General/Advanced/SSL/SSH/Notes form, URI import, test connection, groups, color tags, ask-password prompt).
- Virtualized Navigator Tree with search/filter, Object List/Detail view with object actions, and collapsible Inspector (General, DDL, Fields).

## Phase 3: Custom DataTable, Table Viewer, and SQL Query Workbench (Current Scope)
- Custom Rust `ext/navidog-data-table` forked cleanly from `nsh-base` `v0.8.1` with `UPSTREAM.md` and database grid enhancements (inline edit, Cmd/Ctrl multi-select, drag-range select, multi-column sort indicators, double-click auto-fit, semantic cell states, rectangular paste & multi-format copy hooks).
- Table Viewer: pagination, hybrid `WHERE` + visual Filter Wizard, staged edits + SQL preview + transactional apply, JSON/Hex/Text value drawer, copy as TSV/CSV/JSON/INSERT SQL.
- `crates/navidog-sql` (dialect tokenizer, splitter, formatter, completion engine) and SQL Query Workbench (`Editor`, context completion, multi-result tabs, `EXPLAIN`, transaction controls, SQL history log, snippets).

## Phase 4: Object Designers and Table Maintenance (Current Scope)
- `crates/navidog-schema` lossless table draft model, guarded DDL diff generator, and safe transactional SQLite table rebuilds.
- Visual Table Designer (columns, PK, indexes, FKs, constraints, triggers, options/comments, live SQL preview).
- View, Function/Procedure, Trigger, and Event DDL Designer.
- Database/Schema creation & properties, and dialect-aware Table Maintenance (`ANALYZE`, `OPTIMIZE`, `CHECK`, `REPAIR`, `VACUUM`, `REINDEX`, SQLite `integrity_check`).

## Phase 5: Security, Transfer, Sync, and Backup (Planned)
- User, Role, and Privilege management for MySQL and PostgreSQL.
- Data Import / Export wizards (CSV, JSON, SQL, Excel) with streaming progress.
- Schema Sync, Data Sync, and SQL Dump / Restore utilities.

## Phase 6: Visual Modeling, New Engines, and AI (Planned)
- Interactive ER diagram viewer and editor.
- Non-relational engines (Redis, MongoDB).
- Optional AI SQL assistant and query explainer.
