# Upstream Provenance: `navidog-data-table`

- **Upstream repository**: `https://github.com/longbridge/nsh`
- **Upstream path**: `crates/nsh-base/src/data_table/` (+ `crates/nsh-base/src/window.rs`)
- **Upstream version**: `nsh-base v0.8.1`
- **Upstream commit SHA**: `98b97b1cca7ee1a316e22747458d11c112b44c47`

## Architecture & Merge Policy

All copied upstream files live untouched in `src/data_table/` and `src/window.rs` with the smallest possible import adjustments (`nsh_base::` instead of `crate::`) and minimal extension hooks. All Navidog database spreadsheet extensions live in isolated sibling modules so future upstream pulls from `longbridge/nsh` remain trivial:

1. `src/editing.rs` — Inline cell editing state machine (Enter / double-click / direct typing, Tab / Shift+Tab / Enter commit-and-advance, Escape cancel, NULL / empty string shortcuts).
2. `src/multi_selection.rs` — Non-contiguous Cmd/Ctrl multi-selection (disjoint rows, columns, cells) + header/row-number drag range helpers layered cleanly alongside upstream `cellRangeSelectable`.
3. `src/cell_state.rs` — Database semantic cell & column state hooks (`NULL`, dirty/modified, pending insert, pending delete, PK/FK badges, multi-column sort priority badges).
4. `src/clipboard.rs` — Rectangular matrix paste parser (TSV/CSV) and multi-format copy serializers (`TSV`, `CSV`, `JSON`, dialect-quoted `INSERT INTO ... VALUES ...` SQL).

## Local Deltas in Copied Upstream Files

- `src/data_table/columns.rs`: replaced `crate::sort::sort_by_key` with standard `slice::sort_by_key`.
- `src/data_table/controller.rs`: switched `crate::terminal` -> `nsh_base::terminal`.
- `src/data_table/parts.rs`: switched `crate::text_view::PartStyle` -> `nsh_base::text_view::PartStyle`.
- `src/data_table/view.rs`: switched `crate::` references to `nsh_base::` and added double-click on column resize handles (`handle(...)`) to invoke `dt.fit_column(&key)` automatically.
- `src/data_table/mod.rs`: renamed exported component to `NavidogDataTable` (avoiding name collision with `nsh/base`'s `DataTable`) and exposed multi-column `sorts: Vec<DataTableSort>` prop support.

## Upgrading from Future `longbridge/nsh` Releases

1. Diff upstream `crates/nsh-base/src/data_table` between `98b97b1cca7ee1a316e22747458d11c112b44c47` and target SHA.
2. Apply upstream patch cleanly to `src/data_table/` and `src/window.rs`.
3. Re-verify the 5 small deltas above and run `cargo test -p navidog-data-table`.
