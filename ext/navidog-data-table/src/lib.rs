//! Custom Rust DataTable crate (`navidog-data-table`) derived from `longbridge/nsh`
//! `nsh-base v0.8.1` (`98b97b1cca7ee1a316e22747458d11c112b44c47`), extended with
//! Navidog database spreadsheet capabilities. See `UPSTREAM.md` for delta tracking.

pub mod cell_state;
pub mod clipboard;
mod compat;
pub mod data_table;
pub mod editing;
pub mod multi_selection;
mod window;

use nsh_core::prelude::*;

pub use data_table::{
    DataTable as NavidogDataTable, DataTableApi, DataTableClasses, DataTablePart, DataTableRows,
    DataTableStyles,
};

#[native_module("navidog-data-table")]
fn native(registry: &mut Registry) {
    registry
        .register::<NavidogDataTable>()
        .module::<DataGridOps>();
}

/// Stateless Rust helpers exposed to TSX for matrix clipboard ops, editing navigation,
/// and multi-column sort cycling.
#[module]
pub struct DataGridOps;

#[module]
impl DataGridOps {
    /// Parses TSV clipboard text into rectangular cell patches starting at `(anchor_row, anchor_col)`.
    pub fn parse_paste_tsv(
        text: String,
        anchor_row: u32,
        anchor_col: u32,
        col_count: u32,
        treat_null_literal: bool,
    ) -> Result<String, String> {
        let patches = clipboard::parse_tsv_paste(
            &text,
            anchor_row as usize,
            anchor_col as usize,
            col_count as usize,
            treat_null_literal,
        );
        serde_json::to_string(&patches).map_err(|e| e.to_string())
    }

    /// Formats a cell matrix as TSV.
    pub fn format_tsv(
        columns_json: String,
        rows_json: String,
        include_header: bool,
    ) -> Result<String, String> {
        let cols: Vec<String> = serde_json::from_str(&columns_json).map_err(|e| e.to_string())?;
        let rows: Vec<Vec<Option<String>>> =
            serde_json::from_str(&rows_json).map_err(|e| e.to_string())?;
        Ok(clipboard::format_tsv(&cols, &rows, include_header))
    }

    /// Formats a cell matrix as RFC 4180 CSV.
    pub fn format_csv(
        columns_json: String,
        rows_json: String,
        include_header: bool,
    ) -> Result<String, String> {
        let cols: Vec<String> = serde_json::from_str(&columns_json).map_err(|e| e.to_string())?;
        let rows: Vec<Vec<Option<String>>> =
            serde_json::from_str(&rows_json).map_err(|e| e.to_string())?;
        Ok(clipboard::format_csv(&cols, &rows, include_header))
    }

    /// Formats a cell matrix as pretty-printed JSON.
    pub fn format_json(columns_json: String, rows_json: String) -> Result<String, String> {
        let cols: Vec<String> = serde_json::from_str(&columns_json).map_err(|e| e.to_string())?;
        let rows: Vec<Vec<Option<String>>> =
            serde_json::from_str(&rows_json).map_err(|e| e.to_string())?;
        Ok(clipboard::format_json(&cols, &rows))
    }

    /// Formats a cell matrix as dialect-quoted `INSERT INTO ... VALUES ...` statements.
    pub fn format_insert_sql(
        dialect: String,
        table: String,
        columns_json: String,
        rows_json: String,
    ) -> Result<String, String> {
        let cols: Vec<String> = serde_json::from_str(&columns_json).map_err(|e| e.to_string())?;
        let rows: Vec<Vec<Option<String>>> =
            serde_json::from_str(&rows_json).map_err(|e| e.to_string())?;
        Ok(clipboard::format_insert_sql(&dialect, &table, &cols, &rows))
    }

    /// Cycles a column inside a multi-column sort priority list (`additive = Shift+Click`).
    pub fn toggle_multi_sort(
        current_json: String,
        column: String,
        additive: bool,
    ) -> Result<String, String> {
        let cur: Vec<cell_state::MultiSortIndicator> =
            serde_json::from_str(&current_json).unwrap_or_default();
        let next = cell_state::toggle_multi_sort(&cur, &column, additive);
        serde_json::to_string(&next).map_err(|e| e.to_string())
    }

    /// Computes the next cell coordinate after committing an inline cell edit.
    pub fn next_edit_cell(
        row: u32,
        col: u32,
        advance: String,
        row_count: u32,
        col_count: u32,
    ) -> Result<String, String> {
        let adv = match advance.as_str() {
            "nextColumn" => editing::CommitAdvance::NextColumn,
            "prevColumn" => editing::CommitAdvance::PrevColumn,
            "nextRow" => editing::CommitAdvance::NextRow,
            "prevRow" => editing::CommitAdvance::PrevRow,
            _ => editing::CommitAdvance::None,
        };
        let next = editing::next_editable_cell(
            row as usize,
            col as usize,
            adv,
            row_count as usize,
            col_count as usize,
        );
        serde_json::to_string(&next).map_err(|e| e.to_string())
    }
}
