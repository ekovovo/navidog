//! Inline cell editing state machine for database spreadsheet grids.

use serde::{Deserialize, Serialize};

/// Direction to move after committing an inline cell edit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CommitAdvance {
    None,
    NextColumn,
    PrevColumn,
    NextRow,
    PrevRow,
}

/// Active inline editing session on a single cell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditSession {
    pub row: usize,
    pub col: usize,
    pub original: Option<String>,
    pub draft: Option<String>,
}

/// Result emitted when an edit session commits or cancels.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditCommit {
    pub row: usize,
    pub col: usize,
    pub value: Option<String>,
    pub changed: bool,
    pub next_cell: Option<(usize, usize)>,
}

impl EditSession {
    /// Starts editing on Enter / double-click with the existing cell value.
    pub fn start(row: usize, col: usize, current: Option<String>) -> Self {
        Self {
            row,
            col,
            original: current.clone(),
            draft: current,
        }
    }

    /// Starts editing via direct typing (replaces cell contents with typed text).
    pub fn start_typing(row: usize, col: usize, current: Option<String>, typed: String) -> Self {
        Self {
            row,
            col,
            original: current,
            draft: Some(typed),
        }
    }

    pub fn set_draft(&mut self, text: String) {
        self.draft = Some(text);
    }

    /// Shortcut setting the cell explicitly to SQL `NULL`.
    pub fn set_null(&mut self) {
        self.draft = None;
    }

    /// Shortcut setting the cell explicitly to an empty string `""`.
    pub fn set_empty_string(&mut self) {
        self.draft = Some(String::new());
    }

    /// Commits the edit and calculates the next focus cell based on grid dimensions.
    pub fn commit(
        self,
        advance: CommitAdvance,
        row_count: usize,
        col_count: usize,
    ) -> EditCommit {
        let changed = self.draft != self.original;
        let next_cell = next_editable_cell(self.row, self.col, advance, row_count, col_count);
        EditCommit {
            row: self.row,
            col: self.col,
            value: self.draft,
            changed,
            next_cell,
        }
    }
}

/// Computes the next cell coordinate for `Tab`, `Shift+Tab`, `Enter`, or `Shift+Enter`.
pub fn next_editable_cell(
    row: usize,
    col: usize,
    advance: CommitAdvance,
    row_count: usize,
    col_count: usize,
) -> Option<(usize, usize)> {
    if row_count == 0 || col_count == 0 {
        return None;
    }
    match advance {
        CommitAdvance::None => Some((row.min(row_count - 1), col.min(col_count - 1))),
        CommitAdvance::NextColumn => {
            if col + 1 < col_count {
                Some((row, col + 1))
            } else if row + 1 < row_count {
                Some((row + 1, 0))
            } else {
                Some((row, col))
            }
        }
        CommitAdvance::PrevColumn => {
            if col > 0 {
                Some((row, col - 1))
            } else if row > 0 {
                Some((row - 1, col_count - 1))
            } else {
                Some((0, 0))
            }
        }
        CommitAdvance::NextRow => Some(((row + 1).min(row_count - 1), col)),
        CommitAdvance::PrevRow => Some((row.saturating_sub(1), col)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tab_wraps_to_next_row_and_null_shortcut_marks_dirty() {
        let mut session = EditSession::start(0, 2, Some("hello".into()));
        session.set_null();
        let commit = session.commit(CommitAdvance::NextColumn, 3, 3);
        assert!(commit.changed);
        assert_eq!(commit.value, None);
        assert_eq!(commit.next_cell, Some((1, 0)));

        let prev = next_editable_cell(1, 0, CommitAdvance::PrevColumn, 3, 3);
        assert_eq!(prev, Some((0, 2)));
    }
}
