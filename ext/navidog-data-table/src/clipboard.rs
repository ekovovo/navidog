//! Rectangular TSV/CSV matrix paste parser and multi-format copy serializers
//! (TSV, CSV, JSON, dialect-quoted INSERT SQL).

use serde::{Deserialize, Serialize};

/// Cell patch produced by pasting a rectangular TSV/CSV matrix starting at `(anchor_row, anchor_col)`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatrixPatch {
    pub row: usize,
    pub col: usize,
    pub value: Option<String>,
}

/// Parses clipboard TSV text into rectangular cell patches anchored at `(anchor_row, anchor_col)`.
/// Literal `NULL` tokens (unquoted) map to `None` when `treat_null_literal` is true.
pub fn parse_tsv_paste(
    text: &str,
    anchor_row: usize,
    anchor_col: usize,
    col_count: usize,
    treat_null_literal: bool,
) -> Vec<MatrixPatch> {
    let trimmed = text.trim_end_matches(['\r', '\n']);
    let mut patches = Vec::new();
    let mut row_off = 0usize;
    let bytes = trimmed.as_bytes();
    let mut line_start = 0usize;

    let mut push_line = |line: &str, r_off: usize| {
        for (c_off, raw) in line.split('\t').enumerate() {
            let target_col = anchor_col + c_off;
            if col_count > 0 && target_col >= col_count {
                continue;
            }
            let val = if treat_null_literal && raw == "NULL" {
                None
            } else {
                Some(raw.to_owned())
            };
            patches.push(MatrixPatch {
                row: anchor_row + r_off,
                col: target_col,
                value: val,
            });
        }
    };

    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\r' || bytes[i] == b'\n' {
            push_line(&trimmed[line_start..i], row_off);
            row_off += 1;
            if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                i += 2;
            } else {
                i += 1;
            }
            line_start = i;
        } else {
            i += 1;
        }
    }
    push_line(&trimmed[line_start..], row_off);
    patches
}

fn push_tsv_cell(out: &mut String, s: &str) {
    if !s.contains(['\t', '\n']) {
        out.push_str(s);
        return;
    }
    for ch in s.chars() {
        if ch == '\t' || ch == '\n' {
            out.push(' ');
        } else {
            out.push(ch);
        }
    }
}

/// Formats selected rows as TSV (Excel / spreadsheet compatible).
pub fn format_tsv(columns: &[String], rows: &[Vec<Option<String>>], include_header: bool) -> String {
    let mut out = String::with_capacity(rows.len() * columns.len().max(1) * 12);
    let mut first_line = true;
    if include_header && !columns.is_empty() {
        for (i, col) in columns.iter().enumerate() {
            if i > 0 {
                out.push('\t');
            }
            out.push_str(col);
        }
        first_line = false;
    }
    for row in rows {
        if !first_line {
            out.push('\n');
        }
        first_line = false;
        for (i, cell) in row.iter().enumerate() {
            if i > 0 {
                out.push('\t');
            }
            push_tsv_cell(&mut out, cell.as_deref().unwrap_or("NULL"));
        }
    }
    out
}

fn push_csv_escaped(out: &mut String, s: &str) {
    if !s.contains([',', '"', '\n', '\r']) {
        out.push_str(s);
        return;
    }
    out.push('"');
    for ch in s.chars() {
        if ch == '"' {
            out.push_str("\"\"");
        } else {
            out.push(ch);
        }
    }
    out.push('"');
}

/// Formats selected rows as RFC 4180 CSV.
pub fn format_csv(columns: &[String], rows: &[Vec<Option<String>>], include_header: bool) -> String {
    let mut out = String::with_capacity(rows.len() * columns.len().max(1) * 12);
    let mut first_line = true;
    if include_header && !columns.is_empty() {
        for (i, col) in columns.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            push_csv_escaped(&mut out, col);
        }
        first_line = false;
    }
    for row in rows {
        if !first_line {
            out.push('\n');
        }
        first_line = false;
        for (i, cell) in row.iter().enumerate() {
            if i > 0 {
                out.push(',');
            }
            if let Some(s) = cell.as_deref() {
                push_csv_escaped(&mut out, s);
            }
        }
    }
    out
}

/// Formats selected rows as a pretty-printed JSON array of objects.
pub fn format_json(columns: &[String], rows: &[Vec<Option<String>>]) -> String {
    let objects: Vec<serde_json::Map<String, serde_json::Value>> = rows
        .iter()
        .map(|row| {
            let mut obj = serde_json::Map::with_capacity(columns.len());
            for (idx, col) in columns.iter().enumerate() {
                let val = match row.get(idx).and_then(|v| v.as_ref()) {
                    Some(s) => serde_json::Value::String(s.clone()),
                    None => serde_json::Value::Null,
                };
                obj.insert(col.clone(), val);
            }
            obj
        })
        .collect();
    serde_json::to_string_pretty(&objects).unwrap_or_else(|_| "[]".to_owned())
}

/// Formats selected rows as dialect-quoted `INSERT INTO ... VALUES (...);` statements.
pub fn format_insert_sql(
    dialect: &str,
    table: &str,
    columns: &[String],
    rows: &[Vec<Option<String>>],
) -> String {
    let is_mysql = dialect.eq_ignore_ascii_case("mysql") || dialect.eq_ignore_ascii_case("mariadb");
    let quote_id = |id: &str| {
        if is_mysql {
            format!("`{}`", id.replace('`', "``"))
        } else {
            format!("\"{}\"", id.replace('"', "\"\""))
        }
    };
    let mut prefix = String::new();
    prefix.push_str("INSERT INTO ");
    prefix.push_str(&quote_id(table));
    prefix.push_str(" (");
    for (i, col) in columns.iter().enumerate() {
        if i > 0 {
            prefix.push_str(", ");
        }
        prefix.push_str(&quote_id(col));
    }
    prefix.push_str(") VALUES (");

    let mut out = String::with_capacity(rows.len() * (prefix.len() + columns.len() * 10 + 4));
    for (r_idx, row) in rows.iter().enumerate() {
        if r_idx > 0 {
            out.push('\n');
        }
        out.push_str(&prefix);
        for (i, cell) in row.iter().enumerate() {
            if i > 0 {
                out.push_str(", ");
            }
            match cell {
                None => out.push_str("NULL"),
                Some(s) => {
                    out.push('\'');
                    if !s.contains('\'') {
                        out.push_str(s);
                    } else {
                        for ch in s.chars() {
                            if ch == '\'' {
                                out.push_str("''");
                            } else {
                                out.push(ch);
                            }
                        }
                    }
                    out.push('\'');
                }
            }
        }
        out.push_str(");");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_rectangular_tsv_paste_and_exports_all_formats() {
        let patches = parse_tsv_paste("Alice\tNULL\nBob\t42\n", 1, 0, 3, true);
        assert_eq!(patches.len(), 4);
        assert_eq!(patches[1], MatrixPatch { row: 1, col: 1, value: None });
        assert_eq!(
            patches[3],
            MatrixPatch {
                row: 2,
                col: 1,
                value: Some("42".into())
            }
        );

        let cols = vec!["name".into(), "note".into()];
        let rows = vec![vec![Some("O'Neil, Jr.".into()), None]];
        assert!(format_csv(&cols, &rows, true).contains("\"O'Neil, Jr.\","));
        assert!(format_tsv(&cols, &rows, true).contains("O'Neil, Jr.\tNULL"));
        assert!(format_json(&cols, &rows).contains("\"note\": null"));
        assert_eq!(
            format_insert_sql("mysql", "users", &cols, &rows),
            "INSERT INTO `users` (`name`, `note`) VALUES ('O''Neil, Jr.', NULL);"
        );

        let crlf_patches = parse_tsv_paste("A\t1\r\nB\t2\rC\tNULL\r\n", 0, 0, 2, true);
        assert_eq!(crlf_patches.len(), 6);
        assert_eq!(crlf_patches[4], MatrixPatch { row: 2, col: 0, value: Some("C".into()) });
        assert_eq!(crlf_patches[5], MatrixPatch { row: 2, col: 1, value: None });
    }
}
