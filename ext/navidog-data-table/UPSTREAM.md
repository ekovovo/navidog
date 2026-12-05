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
- `src/data_table/controller.rs`: switched `crate::terminal` -> `nsh_base::terminal`; bound in-process `navidog_db::GridDataset` (`dataset_id`/`dataset_rev`) with O(1) cell text and staged visual flags, O(1) `FxHashMap` `cell_classes` index, and native Rust inline cell editing (`start_edit`/`commit_edit`/`cancel_edit`/`set_cell_null`).
- `src/data_table/parts.rs`: switched `crate::text_view::PartStyle` -> `nsh_base::text_view::PartStyle` and added `row_deleted`, `row_inserted`, `cell_null`, `cell_dirty`, `cell_editor`, and `cell_editor_input` styling parts.
- `src/data_table/view.rs`: switched `crate::` references to `nsh_base::`, added double-click on column resize handles (`handle(...)`) to invoke `dt.fit_column(&key)`, added pure-Rust dataset row/cell state styling + `tabular_nums`, and rendered the native Rust `input()` inline cell editor in `cell_editor_overlay` above `hit_layer`.
- `src/data_table/mod.rs`: renamed exported component to `NavidogDataTable` (avoiding name collision with `nsh/base`'s `DataTable`), added `data_index`/`tabular_nums` column fields, `dataset_id`/`dataset_rev`/`editable` props, `CellEditCommit`/`EditingChange` events, and `start_edit`/`cancel_edit`/`set_cell_null` ref methods.

## Upgrading from Future `longbridge/nsh` Releases

1. Diff upstream `crates/nsh-base/src/data_table` between `98b97b1cca7ee1a316e22747458d11c112b44c47` and target SHA.
2. Apply upstream patch cleanly to `src/data_table/` and `src/window.rs`.
3. Re-verify the 5 small deltas above and run `cargo test -p navidog-data-table`.
