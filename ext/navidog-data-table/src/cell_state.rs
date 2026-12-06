//! Database semantic cell states and multi-column sort priority badges.

use serde::{Deserialize, Serialize};

/// Semantic visual state of a database table cell.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CellVisualState {
    #[default]
    Normal,
    Null,
    Dirty,
    Inserted,
    Deleted,
}

/// Column header key badge shown next to column titles.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ColumnKeyBadge {
    Pk,
    Fk,
    PkFk,
}

/// Multi-column sort descriptor with 1-based priority badge.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiSortIndicator {
    pub column: String,
    pub direction: SortDir,
    #[serde(default)]
    pub priority: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortDir {
    #[serde(alias = "ascending")]
    Asc,
    #[serde(alias = "descending")]
    Desc,
}

/// Cycles a column's sort state inside a multi-column sort stack (click = single, Shift+click = multi).
pub fn toggle_multi_sort(
    current: &[MultiSortIndicator],
    column: &str,
    additive: bool,
) -> Vec<MultiSortIndicator> {
    let mut next: Vec<(String, SortDir)> = if additive {
        current.iter().map(|s| (s.column.clone(), s.direction)).collect()
    } else {
        current
            .iter()
            .filter(|s| s.column == column)
            .map(|s| (s.column.clone(), s.direction))
            .collect()
    };

    if let Some(pos) = next.iter().position(|(c, _)| c == column) {
        match next[pos].1 {
            SortDir::Asc => next[pos].1 = SortDir::Desc,
            SortDir::Desc => {
                next.remove(pos);
            }
        }
    } else {
        next.push((column.to_owned(), SortDir::Asc));
    }

    next.into_iter()
        .enumerate()
        .map(|(idx, (col, direction))| MultiSortIndicator {
            column: col,
            direction,
            priority: idx + 1,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cycles_single_and_multi_column_sort_priorities() {
        let s1 = toggle_multi_sort(&[], "created_at", false);
        assert_eq!(s1.len(), 1);
        assert_eq!(s1[0].direction, SortDir::Asc);
        assert_eq!(s1[0].priority, 1);

        let s2 = toggle_multi_sort(&s1, "id", true);
        assert_eq!(s2.len(), 2);
        assert_eq!(s2[1].column, "id");
        assert_eq!(s2[1].priority, 2);

        let s3 = toggle_multi_sort(&s2, "created_at", true);
        assert_eq!(s3[0].direction, SortDir::Desc);
        let s4 = toggle_multi_sort(&s3, "created_at", true);
        assert_eq!(s4.len(), 1);
        assert_eq!(s4[0].column, "id");
        assert_eq!(s4[0].priority, 1);
    }

    #[test]
    fn json_roundtrip_and_direction_aliases() {
        let asc: Vec<MultiSortIndicator> =
            serde_json::from_str(r#"[{"column":"id","direction":"asc","priority":1}]"#).unwrap();
        let desc = toggle_multi_sort(&asc, "id", false);
        assert_eq!(desc.len(), 1);
        assert_eq!(desc[0].direction, SortDir::Desc);

        let cleared = toggle_multi_sort(&desc, "id", false);
        assert!(cleared.is_empty());

        let legacy: Vec<MultiSortIndicator> =
            serde_json::from_str(r#"[{"column":"id","direction":"ascending"}]"#).unwrap();
        let next = toggle_multi_sort(&legacy, "id", false);
        assert_eq!(next[0].direction, SortDir::Desc);
    }
}
