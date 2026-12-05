//! Non-contiguous Cmd/Ctrl multi-selection and drag-range support layered alongside
//! upstream `nsh-base` `DataTable` cell range selection.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellCoord {
    pub row: usize,
    pub col: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CellRect {
    pub start_row: usize,
    pub end_row: usize,
    pub start_col: usize,
    pub end_col: usize,
}

impl CellRect {
    pub fn normalized(a: CellCoord, b: CellCoord) -> Self {
        Self {
            start_row: a.row.min(b.row),
            end_row: a.row.max(b.row),
            start_col: a.col.min(b.col),
            end_col: a.col.max(b.col),
        }
    }

    pub fn contains(&self, coord: CellCoord) -> bool {
        coord.row >= self.start_row
            && coord.row <= self.end_row
            && coord.col >= self.start_col
            && coord.col <= self.end_col
    }
}

/// Rich selection supporting rectangular ranges plus Cmd/Ctrl disjoint rows, columns, and cells.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiSelection {
    pub anchor: Option<CellCoord>,
    pub active: Option<CellCoord>,
    pub rects: Vec<CellRect>,
    pub rows: BTreeSet<usize>,
    pub cols: BTreeSet<usize>,
    pub cells: BTreeSet<CellCoord>,
}

impl MultiSelection {
    pub fn clear(&mut self) {
        self.anchor = None;
        self.active = None;
        self.rects.clear();
        self.rows.clear();
        self.cols.clear();
        self.cells.clear();
    }

    /// Plain click on a cell replaces the selection.
    pub fn select_cell(&mut self, coord: CellCoord, additive: bool) {
        if !additive {
            self.clear();
        }
        self.anchor = Some(coord);
        self.active = Some(coord);
        if additive && self.cells.contains(&coord) {
            self.cells.remove(&coord);
        } else {
            self.cells.insert(coord);
        }
    }

    /// Shift-click or pointer drag extends the latest rectangular range from `anchor`.
    pub fn extend_range(&mut self, to: CellCoord) {
        let anchor = self.anchor.unwrap_or(to);
        self.anchor = Some(anchor);
        self.active = Some(to);
        let rect = CellRect::normalized(anchor, to);
        self.cells.clear();
        if self.rects.is_empty() {
            self.rects.push(rect);
        } else {
            *self.rects.last_mut().unwrap() = rect;
        }
    }

    /// Cmd/Ctrl click or row-number drag on whole rows.
    pub fn toggle_row(&mut self, row: usize, additive: bool) {
        if !additive {
            self.clear();
        }
        if additive && self.rows.contains(&row) {
            self.rows.remove(&row);
        } else {
            self.rows.insert(row);
        }
    }

    /// Row-number header drag selecting a contiguous band of rows.
    pub fn select_row_range(&mut self, from_row: usize, to_row: usize, additive: bool) {
        if !additive {
            self.clear();
        }
        let lo = from_row.min(to_row);
        let hi = from_row.max(to_row);
        for r in lo..=hi {
            self.rows.insert(r);
        }
    }

    /// Column header click/drag selection.
    pub fn toggle_column(&mut self, col: usize, additive: bool) {
        if !additive {
            self.clear();
        }
        if additive && self.cols.contains(&col) {
            self.cols.remove(&col);
        } else {
            self.cols.insert(col);
        }
    }

    pub fn is_selected(&self, coord: CellCoord) -> bool {
        self.rows.contains(&coord.row)
            || self.cols.contains(&coord.col)
            || self.cells.contains(&coord)
            || self.rects.iter().any(|r| r.contains(coord))
    }

    /// Returns all unique row indices affected by the current selection (for Delete Selected Rows).
    pub fn selected_row_indices(&self, row_count: usize) -> Vec<usize> {
        let mut set = BTreeSet::new();
        for &r in &self.rows {
            if r < row_count {
                set.insert(r);
            }
        }
        for c in &self.cells {
            if c.row < row_count {
                set.insert(c.row);
            }
        }
        for rect in &self.rects {
            for r in rect.start_row..=rect.end_row.min(row_count.saturating_sub(1)) {
                set.insert(r);
            }
        }
        if !self.cols.is_empty() {
            for r in 0..row_count {
                set.insert(r);
            }
        }
        set.into_iter().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_drag_rect_and_non_contiguous_cmd_selection() {
        let mut sel = MultiSelection::default();
        sel.select_cell(CellCoord { row: 1, col: 1 }, false);
        sel.extend_range(CellCoord { row: 3, col: 2 });
        assert!(sel.is_selected(CellCoord { row: 2, col: 2 }));
        assert!(!sel.is_selected(CellCoord { row: 4, col: 2 }));

        // Cmd+click adds non-contiguous row 7
        sel.toggle_row(7, true);
        assert!(sel.is_selected(CellCoord { row: 7, col: 0 }));
        assert_eq!(sel.selected_row_indices(10), vec![1, 2, 3, 7]);
    }
}
