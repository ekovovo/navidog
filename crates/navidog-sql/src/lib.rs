use std::collections::{BTreeMap, HashSet};

use navidog_core::Dialect;
use serde::{Deserialize, Serialize};

/// A single SQL statement with byte offsets inside the editor buffer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SqlStatement {
    pub text: String,
    pub start: usize,
    pub end: usize,
}

/// Token kind produced by the dialect-aware SQL lexer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokenKind {
    Word,
    String,
    QuotedIdent,
    Number,
    Comment,
    Symbol,
    Semicolon,
    Whitespace,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    pub kind: TokenKind,
    pub text: String,
    pub start: usize,
    pub end: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct TokenSpan {
    kind: TokenKind,
    start: usize,
    end: usize,
}

impl TokenSpan {
    #[inline]
    fn text<'a>(self, sql: &'a str) -> &'a str {
        &sql[self.start..self.end]
    }
}

/// Zero-copy internal lexer producing byte-offset token spans into `sql`.
fn tokenize_spans(dialect: Dialect, sql: &str) -> Vec<TokenSpan> {
    let mut tokens = Vec::with_capacity((sql.len() / 6).max(8));
    let bytes = sql.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        let start = i;
        let b = bytes[i];

        if b.is_ascii_whitespace() {
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            tokens.push(TokenSpan {
                kind: TokenKind::Whitespace,
                start,
                end: i,
            });
            continue;
        }

        // Line comment: `--` or MySQL `#`
        if (b == b'-' && i + 1 < bytes.len() && bytes[i + 1] == b'-')
            || (b == b'#' && matches!(dialect, Dialect::MySql | Dialect::MariaDb))
        {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
            tokens.push(TokenSpan {
                kind: TokenKind::Comment,
                start,
                end: i,
            });
            continue;
        }

        // Block comment: `/* ... */`
        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
            tokens.push(TokenSpan {
                kind: TokenKind::Comment,
                start,
                end: i,
            });
            continue;
        }

        // PostgreSQL dollar-quoted string: `$tag$ ... $tag$`
        if b == b'$' && dialect == Dialect::Postgres {
            let mut j = i + 1;
            while j < bytes.len() && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_') {
                j += 1;
            }
            if j < bytes.len() && bytes[j] == b'$' {
                let tag = &sql[i..=j];
                let mut k = j + 1;
                if let Some(pos) = sql[k..].find(tag) {
                    k += pos + tag.len();
                } else {
                    k = bytes.len();
                }
                i = k;
                tokens.push(TokenSpan {
                    kind: TokenKind::String,
                    start,
                    end: i,
                });
                continue;
            }
        }

        // Single-quoted string literal
        if b == b'\'' {
            i += 1;
            while i < bytes.len() {
                if bytes[i] == b'\\' && matches!(dialect, Dialect::MySql | Dialect::MariaDb) {
                    i = (i + 2).min(bytes.len());
                } else if bytes[i] == b'\'' {
                    i += 1;
                    if i < bytes.len() && bytes[i] == b'\'' {
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            tokens.push(TokenSpan {
                kind: TokenKind::String,
                start,
                end: i,
            });
            continue;
        }

        // Quoted identifier: `"..."` or `` `...` ``
        if b == b'"' || b == b'`' {
            let quote = b;
            i += 1;
            while i < bytes.len() {
                if bytes[i] == quote {
                    i += 1;
                    if i < bytes.len() && bytes[i] == quote {
                        i += 1;
                    } else {
                        break;
                    }
                } else {
                    i += 1;
                }
            }
            tokens.push(TokenSpan {
                kind: TokenKind::QuotedIdent,
                start,
                end: i,
            });
            continue;
        }

        if b == b';' {
            i += 1;
            tokens.push(TokenSpan {
                kind: TokenKind::Semicolon,
                start,
                end: i,
            });
            continue;
        }

        if b.is_ascii_digit() {
            while i < bytes.len() && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'.') {
                i += 1;
            }
            tokens.push(TokenSpan {
                kind: TokenKind::Number,
                start,
                end: i,
            });
            continue;
        }

        if b.is_ascii_alphabetic() || b == b'_' {
            while i < bytes.len()
                && (bytes[i].is_ascii_alphanumeric() || bytes[i] == b'_' || bytes[i] == b'$')
            {
                i += 1;
            }
            tokens.push(TokenSpan {
                kind: TokenKind::Word,
                start,
                end: i,
            });
            continue;
        }

        // Advance one full UTF-8 char for any other symbol.
        let ch_len = sql[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        i += ch_len;
        tokens.push(TokenSpan {
            kind: TokenKind::Symbol,
            start,
            end: i,
        });
    }

    tokens
}

/// Tokenizes SQL across MySQL, MariaDB, PostgreSQL, and SQLite syntax.
pub fn tokenize(dialect: Dialect, sql: &str) -> Vec<Token> {
    tokenize_spans(dialect, sql)
        .into_iter()
        .map(|span| Token {
            kind: span.kind,
            text: span.text(sql).to_owned(),
            start: span.start,
            end: span.end,
        })
        .collect()
}

/// Splits `sql` into trimmed byte ranges `(start, end)` in a single zero-copy pass.
fn split_statement_ranges(spans: &[TokenSpan], sql: &str) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    let mut seg_start = 0usize;
    let mut seg_has_code = false;

    let push_segment = |out: &mut Vec<(usize, usize)>, start: usize, end: usize, has_code: bool| {
        if !has_code {
            return;
        }
        let slice = &sql[start..end];
        let trimmed = slice.trim();
        if trimmed.is_empty() {
            return;
        }
        let lead = slice.len() - slice.trim_start().len();
        let abs_start = start + lead;
        let abs_end = abs_start + trimmed.len();
        out.push((abs_start, abs_end));
    };

    for tok in spans {
        if tok.kind == TokenKind::Semicolon {
            push_segment(&mut out, seg_start, tok.start, seg_has_code);
            seg_start = tok.end;
            seg_has_code = false;
        } else if !matches!(tok.kind, TokenKind::Whitespace | TokenKind::Comment) {
            seg_has_code = true;
        }
    }
    push_segment(&mut out, seg_start, sql.len(), seg_has_code);
    out
}

/// Splits a SQL script into individual statements with original byte offsets.
pub fn split_statements(dialect: Dialect, sql: &str) -> Vec<SqlStatement> {
    let spans = tokenize_spans(dialect, sql);
    split_statement_ranges(&spans, sql)
        .into_iter()
        .map(|(start, end)| SqlStatement {
            text: sql[start..end].to_owned(),
            start,
            end,
        })
        .collect()
}

fn statement_range_at_offset(
    spans: &[TokenSpan],
    sql: &str,
    cursor_offset: usize,
) -> Option<(usize, usize)> {
    let ranges = split_statement_ranges(spans, sql);
    if ranges.is_empty() {
        return None;
    }
    let clamped = cursor_offset.min(sql.len());
    if let Some(&found) = ranges
        .iter()
        .find(|&&(start, end)| clamped >= start && clamped <= end + 1)
    {
        return Some(found);
    }
    ranges
        .iter()
        .rev()
        .find(|&&(start, _)| start <= clamped)
        .or_else(|| ranges.first())
        .copied()
}

/// Returns the SQL statement surrounding `cursor_offset`, or the nearest preceding statement.
pub fn statement_at_offset(
    dialect: Dialect,
    sql: &str,
    cursor_offset: usize,
) -> Option<SqlStatement> {
    let spans = tokenize_spans(dialect, sql);
    let (start, end) = statement_range_at_offset(&spans, sql, cursor_offset)?;
    Some(SqlStatement {
        text: sql[start..end].to_owned(),
        start,
        end,
    })
}

/// Returns true if any statement in `sql` starts with a keyword that may mutate schema metadata
/// (including DDL, procedural blocks, and SQL-text `ROLLBACK`/`ABORT` of transactional DDL).
pub fn contains_ddl_statement(dialect: Dialect, sql: &str) -> bool {
    let spans = tokenize_spans(dialect, sql);
    let mut at_stmt_start = true;
    for tok in spans {
        match tok.kind {
            TokenKind::Whitespace | TokenKind::Comment => continue,
            TokenKind::Semicolon => {
                at_stmt_start = true;
            }
            TokenKind::Word if at_stmt_start => {
                let word = tok.text(sql);
                if word.eq_ignore_ascii_case("CREATE")
                    || word.eq_ignore_ascii_case("ALTER")
                    || word.eq_ignore_ascii_case("DROP")
                    || word.eq_ignore_ascii_case("RENAME")
                    || word.eq_ignore_ascii_case("TRUNCATE")
                    || word.eq_ignore_ascii_case("COMMENT")
                    || word.eq_ignore_ascii_case("DO")
                    || word.eq_ignore_ascii_case("CALL")
                    || word.eq_ignore_ascii_case("ROLLBACK")
                    || word.eq_ignore_ascii_case("ABORT")
                {
                    return true;
                }
                at_stmt_start = false;
            }
            _ => {
                at_stmt_start = false;
            }
        }
    }
    false
}

const MAJOR_KEYWORDS: &[&str] = &[
    "SELECT",
    "FROM",
    "WHERE",
    "GROUP",
    "HAVING",
    "ORDER",
    "LIMIT",
    "OFFSET",
    "VALUES",
    "SET",
    "UNION",
    "EXCEPT",
    "INTERSECT",
    "RETURNING",
    "INNER",
    "LEFT",
    "RIGHT",
    "FULL",
    "CROSS",
    "JOIN",
];

const ALL_KEYWORDS: &[&str] = &[
    "SELECT", "DISTINCT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "IS", "NULL", "AS", "ON",
    "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "GROUP", "BY", "HAVING", "ORDER",
    "ASC", "DESC", "LIMIT", "OFFSET", "UNION", "ALL", "INSERT", "INTO", "VALUES", "UPDATE", "SET",
    "DELETE", "CREATE", "ALTER", "DROP", "TABLE", "VIEW", "INDEX", "TRIGGER", "DATABASE", "SCHEMA",
    "PRIMARY", "KEY", "FOREIGN", "REFERENCES", "UNIQUE", "CHECK", "DEFAULT", "CONSTRAINT", "IF",
    "EXISTS", "BEGIN", "COMMIT", "ROLLBACK", "TRANSACTION", "CASE", "WHEN", "THEN", "ELSE", "END",
    "LIKE", "ILIKE", "BETWEEN", "CAST", "RETURNING", "EXPLAIN", "ANALYZE", "COUNT", "SUM", "AVG",
    "MIN", "MAX", "COALESCE", "NOW", "CURRENT_TIMESTAMP",
];

/// Formats a SQL script with normalized keyword casing and clean clause line breaks.
pub fn format_sql(dialect: Dialect, sql: &str) -> String {
    let keyword_set: HashSet<&str> = ALL_KEYWORDS.iter().copied().collect();
    let major_set: HashSet<&str> = MAJOR_KEYWORDS.iter().copied().collect();

    let all_spans = tokenize_spans(dialect, sql);
    let ranges = split_statement_ranges(&all_spans, sql);
    if ranges.is_empty() {
        return sql.trim().to_owned();
    }

    let formatted: Vec<String> = ranges
        .iter()
        .map(|&(start, end)| {
            let mut out = String::with_capacity(end - start + 16);
            let mut paren_depth: usize = 0;
            let mut prev_word_upper = String::new();

            let first = all_spans.partition_point(|t| t.start < start);
            for &tok in all_spans[first..].iter().take_while(|t| t.start < end) {
                let text = tok.text(sql);
                match tok.kind {
                    TokenKind::Whitespace => {
                        if !out.is_empty() && !out.ends_with([' ', '\n', '(']) {
                            out.push(' ');
                        }
                    }
                    TokenKind::Comment => {
                        if !out.is_empty() && !out.ends_with(['\n', ' ']) {
                            out.push(' ');
                        }
                        out.push_str(text.trim_end_matches('\r'));
                        if text.starts_with("--") || text.starts_with('#') {
                            out.push('\n');
                        }
                    }
                    TokenKind::Word => {
                        let upper = text.to_ascii_uppercase();
                        let is_kw = keyword_set.contains(upper.as_str());
                        let is_clause = paren_depth == 0
                            && major_set.contains(upper.as_str())
                            && !(upper == "JOIN"
                                && matches!(
                                    prev_word_upper.as_str(),
                                    "INNER" | "LEFT" | "RIGHT" | "FULL" | "CROSS" | "OUTER"
                                ));

                        if is_clause && !out.is_empty() {
                            while out.ends_with(' ') {
                                out.pop();
                            }
                            if !out.ends_with('\n') {
                                out.push('\n');
                            }
                        } else if paren_depth == 0 && matches!(upper.as_str(), "AND" | "OR") {
                            while out.ends_with(' ') {
                                out.pop();
                            }
                            if !out.ends_with('\n') {
                                out.push('\n');
                            }
                            out.push_str("  ");
                        }

                        if is_kw {
                            out.push_str(&upper);
                        } else {
                            out.push_str(text);
                        }
                        prev_word_upper = upper;
                    }
                    TokenKind::Symbol => {
                        match text {
                            "(" => {
                                paren_depth += 1;
                                out.push('(');
                            }
                            ")" => {
                                paren_depth = paren_depth.saturating_sub(1);
                                while out.ends_with(' ') {
                                    out.pop();
                                }
                                out.push(')');
                            }
                            "," => {
                                while out.ends_with(' ') {
                                    out.pop();
                                }
                                out.push_str(", ");
                            }
                            "." => {
                                while out.ends_with(' ') {
                                    out.pop();
                                }
                                out.push('.');
                            }
                            other => {
                                out.push_str(other);
                            }
                        }
                        prev_word_upper.clear();
                    }
                    _ => {
                        out.push_str(text);
                        prev_word_upper.clear();
                    }
                }
            }
            out.trim().to_owned()
        })
        .collect();

    formatted.join(";\n\n") + ";"
}

/// Catalog metadata supplied to the context-aware SQL completion engine.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionCatalog {
    /// Table/view name -> list of column names.
    pub tables: BTreeMap<String, Vec<String>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CompletionKind {
    Table,
    Column,
    Keyword,
    Function,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionItem {
    pub label: String,
    pub insert_text: String,
    pub kind: CompletionKind,
    pub detail: Option<String>,
}

/// Produces context-aware SQL completions (tables, alias-scoped columns, keywords).
pub fn complete_sql(
    dialect: Dialect,
    sql: &str,
    cursor_offset: usize,
    catalog: &CompletionCatalog,
) -> Vec<CompletionItem> {
    let clamped = cursor_offset.min(sql.len());
    let before = &sql[..clamped];

    // Extract current word prefix and optional qualifier (`alias.col`).
    let mut word_start = clamped;
    while word_start > 0 {
        let ch = before.as_bytes()[word_start - 1];
        if ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'$' {
            word_start -= 1;
        } else {
            break;
        }
    }
    let prefix = before[word_start..clamped].to_ascii_lowercase();

    let qualifier = if word_start >= 2 && before.as_bytes()[word_start - 1] == b'.' {
        let mut q_start = word_start - 1;
        while q_start > 0 {
            let ch = before.as_bytes()[q_start - 1];
            if ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'$' {
                q_start -= 1;
            } else {
                break;
            }
        }
        let q = &before[q_start..word_start - 1];
        if q.is_empty() { None } else { Some(q.to_owned()) }
    } else {
        None
    };

    // Single zero-copy lex pass for statement location, alias extraction, and previous keyword.
    let all_spans = tokenize_spans(dialect, sql);
    let (stmt_start, stmt_end) =
        statement_range_at_offset(&all_spans, sql, clamped).unwrap_or((0, sql.len()));
    let stmt_spans: Vec<TokenSpan> = all_spans
        .iter()
        .copied()
        .filter(|t| {
            t.start >= stmt_start
                && t.end <= stmt_end
                && !matches!(t.kind, TokenKind::Whitespace | TokenKind::Comment)
        })
        .collect();
    let aliases = extract_table_aliases(&stmt_spans, sql, catalog);

    let mut items = Vec::new();
    let mut seen = HashSet::new();

    // 1. Qualified completion (`alias.` or `table.`)
    if let Some(qual) = qualifier {
        let target_table = aliases
            .get(&qual.to_ascii_lowercase())
            .cloned()
            .or_else(|| {
                catalog
                    .tables
                    .keys()
                    .find(|t| t.eq_ignore_ascii_case(&qual))
                    .cloned()
            });
        if let Some(tbl) = target_table {
            if let Some(cols) = catalog.tables.get(&tbl) {
                for col in cols {
                    if col.to_ascii_lowercase().starts_with(&prefix) {
                        items.push(CompletionItem {
                            label: col.clone(),
                            insert_text: col.clone(),
                            kind: CompletionKind::Column,
                            detail: Some(tbl.clone()),
                        });
                    }
                }
            }
        }
        return items;
    }

    // Determine the last significant keyword before the cursor from the existing spans.
    let prev_kw = all_spans
        .iter()
        .rev()
        .find(|t| t.end <= word_start && t.kind == TokenKind::Word)
        .map(|t| t.text(sql).to_ascii_uppercase())
        .unwrap_or_default();

    let expect_table = matches!(
        prev_kw.as_str(),
        "FROM" | "JOIN" | "INTO" | "UPDATE" | "TABLE" | "TRUNCATE" | "DESC" | "DESCRIBE"
    );

    // 2. Suggest tables first after FROM/JOIN/UPDATE/INTO.
    if expect_table {
        for tbl in catalog.tables.keys() {
            if tbl.to_ascii_lowercase().contains(&prefix) && seen.insert(format!("t:{tbl}")) {
                items.push(CompletionItem {
                    label: tbl.clone(),
                    insert_text: tbl.clone(),
                    kind: CompletionKind::Table,
                    detail: Some("table".to_owned()),
                });
            }
        }
    }

    // 3. Suggest columns from referenced tables in the current statement.
    let referenced_tables: HashSet<String> = aliases.values().cloned().collect();
    for tbl in &referenced_tables {
        if let Some(cols) = catalog.tables.get(tbl) {
            for col in cols {
                if col.to_ascii_lowercase().contains(&prefix)
                    && seen.insert(format!("c:{tbl}.{col}"))
                {
                    items.push(CompletionItem {
                        label: col.clone(),
                        insert_text: col.clone(),
                        kind: CompletionKind::Column,
                        detail: Some(tbl.clone()),
                    });
                }
            }
        }
    }

    // 4. Suggest remaining tables.
    if !expect_table {
        for tbl in catalog.tables.keys() {
            if tbl.to_ascii_lowercase().contains(&prefix) && seen.insert(format!("t:{tbl}")) {
                items.push(CompletionItem {
                    label: tbl.clone(),
                    insert_text: tbl.clone(),
                    kind: CompletionKind::Table,
                    detail: Some("table".to_owned()),
                });
            }
        }
    }

    // 5. Suggest SQL keywords & functions matching prefix.
    for kw in ALL_KEYWORDS {
        if kw.to_ascii_lowercase().starts_with(&prefix) && seen.insert(format!("k:{kw}")) {
            let is_fn = matches!(
                *kw,
                "COUNT" | "SUM" | "AVG" | "MIN" | "MAX" | "COALESCE" | "NOW" | "CAST"
            );
            items.push(CompletionItem {
                label: (*kw).to_owned(),
                insert_text: if is_fn {
                    format!("{kw}()")
                } else {
                    (*kw).to_owned()
                },
                kind: if is_fn {
                    CompletionKind::Function
                } else {
                    CompletionKind::Keyword
                },
                detail: None,
            });
        }
    }

    items.truncate(40);
    items
}

fn extract_table_aliases(
    tokens: &[TokenSpan],
    sql: &str,
    catalog: &CompletionCatalog,
) -> BTreeMap<String, String> {
    let keyword_set: HashSet<&str> = ALL_KEYWORDS.iter().copied().collect();
    let mut aliases = BTreeMap::new();

    let mut i = 0;
    while i < tokens.len() {
        if tokens[i].kind == TokenKind::Word {
            let word = tokens[i].text(sql);
            if (word.eq_ignore_ascii_case("FROM")
                || word.eq_ignore_ascii_case("JOIN")
                || word.eq_ignore_ascii_case("UPDATE")
                || word.eq_ignore_ascii_case("INTO"))
                && i + 1 < tokens.len()
            {
                let mut idx = i + 1;
                let mut raw_table = strip_ident_quotes(tokens[idx].text(sql));
                // Handle schema.table
                if idx + 2 < tokens.len() && tokens[idx + 1].text(sql) == "." {
                    raw_table = strip_ident_quotes(tokens[idx + 2].text(sql));
                    idx += 2;
                }
                let matched_table = catalog
                    .tables
                    .keys()
                    .find(|t| t.eq_ignore_ascii_case(raw_table))
                    .cloned()
                    .unwrap_or_else(|| raw_table.to_owned());
                aliases.insert(matched_table.to_ascii_lowercase(), matched_table.clone());

                // Optional `AS alias` or bare `alias`
                if idx + 1 < tokens.len() && tokens[idx + 1].kind == TokenKind::Word {
                    let next_text = tokens[idx + 1].text(sql);
                    if next_text.eq_ignore_ascii_case("AS") && idx + 2 < tokens.len() {
                        let alias = strip_ident_quotes(tokens[idx + 2].text(sql));
                        aliases.insert(alias.to_ascii_lowercase(), matched_table);
                    } else if !keyword_set.contains(next_text.to_ascii_uppercase().as_str()) {
                        let alias = strip_ident_quotes(next_text);
                        aliases.insert(alias.to_ascii_lowercase(), matched_table);
                    }
                }
            }
        }
        i += 1;
    }

    aliases
}

fn strip_ident_quotes(s: &str) -> &str {
    s.trim_matches(|c| c == '"' || c == '`')
}

/// Extracts `(schema, table)` when a SQL statement is a single-table editable `SELECT`.
/// Returns `None` for JOINs, aggregates (`GROUP BY`/`HAVING`), `DISTINCT`, set ops, or subqueries.
pub fn editable_source_table(dialect: Dialect, sql: &str) -> Option<(Option<String>, String)> {
    let tokens: Vec<TokenSpan> = tokenize_spans(dialect, sql)
        .into_iter()
        .filter(|t| !matches!(t.kind, TokenKind::Whitespace | TokenKind::Comment))
        .collect();
    if tokens.is_empty() {
        return None;
    }

    let is_word = |t: TokenSpan, kw: &str| t.kind == TokenKind::Word && t.text(sql).eq_ignore_ascii_case(kw);
    let unquote_ident = |t: TokenSpan| -> Option<String> {
        let s = t.text(sql);
        match t.kind {
            TokenKind::Word => Some(s.to_owned()),
            TokenKind::QuotedIdent => {
                if s.len() >= 2 {
                    Some(s[1..s.len() - 1].replace("\"\"", "\"").replace("``", "`"))
                } else {
                    None
                }
            }
            _ => None,
        }
    };

    if !is_word(tokens[0], "SELECT") {
        return None;
    }
    if tokens.get(1).copied().is_some_and(|t| is_word(t, "DISTINCT")) {
        return None;
    }

    // Scan top-level (paren depth == 0) tokens to locate FROM and reject non-editable constructs.
    let mut depth = 0i32;
    let mut from_idx: Option<usize> = None;
    for (idx, &tok) in tokens.iter().enumerate() {
        let text = tok.text(sql);
        if tok.kind == TokenKind::Symbol {
            if text == "(" {
                depth += 1;
                continue;
            } else if text == ")" {
                depth -= 1;
                continue;
            }
        }
        if depth != 0 {
            continue;
        }
        if tok.kind == TokenKind::Word {
            if text.eq_ignore_ascii_case("JOIN")
                || text.eq_ignore_ascii_case("UNION")
                || text.eq_ignore_ascii_case("INTERSECT")
                || text.eq_ignore_ascii_case("EXCEPT")
                || text.eq_ignore_ascii_case("GROUP")
                || text.eq_ignore_ascii_case("HAVING")
            {
                return None;
            }
            if text.eq_ignore_ascii_case("FROM") && from_idx.is_none() {
                from_idx = Some(idx);
            }
        }
    }

    let mut idx = from_idx? + 1;
    let first = unquote_ident(*tokens.get(idx)?)?;
    idx += 1;

    // Optional `schema.table` qualification
    let (schema, table) = if tokens
        .get(idx)
        .copied()
        .is_some_and(|t| t.kind == TokenKind::Symbol && t.text(sql) == ".")
    {
        idx += 1;
        let second = unquote_ident(*tokens.get(idx)?)?;
        idx += 1;
        (Some(first), second)
    } else {
        (None, first)
    };

    // Reject comma-separated multi-table FROM (`FROM a, b` or `FROM a AS x, b`)
    while let Some(&tok) = tokens.get(idx) {
        if tok.kind == TokenKind::Semicolon {
            break;
        }
        let text = tok.text(sql);
        if tok.kind == TokenKind::Symbol && text == "," {
            return None;
        }
        if tok.kind == TokenKind::Word
            && (text.eq_ignore_ascii_case("WHERE")
                || text.eq_ignore_ascii_case("ORDER")
                || text.eq_ignore_ascii_case("LIMIT")
                || text.eq_ignore_ascii_case("OFFSET")
                || text.eq_ignore_ascii_case("FETCH")
                || text.eq_ignore_ascii_case("FOR")
                || text.eq_ignore_ascii_case("WINDOW"))
        {
            break;
        }
        idx += 1;
    }

    Some((schema, table))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_single_table_editable_select() {
        assert_eq!(
            editable_source_table(Dialect::Postgres, "SELECT * FROM \"public\".\"users\" WHERE id > 1"),
            Some((Some("public".into()), "users".into()))
        );
        assert_eq!(
            editable_source_table(Dialect::MySql, "SELECT id, name FROM `orders` o ORDER BY id DESC LIMIT 50;"),
            Some((None, "orders".into()))
        );
        assert_eq!(
            editable_source_table(Dialect::Postgres, "SELECT DISTINCT name FROM users"),
            None
        );
        assert_eq!(
            editable_source_table(Dialect::Postgres, "SELECT * FROM users u JOIN orders o ON o.user_id = u.id"),
            None
        );
        assert_eq!(
            editable_source_table(Dialect::Postgres, "SELECT * FROM users, orders"),
            None
        );
        assert_eq!(
            editable_source_table(Dialect::Sqlite, "SELECT role, COUNT(*) FROM users GROUP BY role"),
            None
        );
    }

    #[test]
    fn splits_and_locates_statement_at_cursor() {
        let sql = "SELECT 1; SELECT 'a;b' FROM users; DELETE FROM logs;";
        let stmts = split_statements(Dialect::Postgres, sql);
        assert_eq!(stmts.len(), 3);
        let mid = statement_at_offset(Dialect::Postgres, sql, 16).unwrap();
        assert_eq!(mid.text, "SELECT 'a;b' FROM users");
    }

    #[test]
    fn formats_select_with_clean_clauses() {
        let formatted = format_sql(
            Dialect::MySql,
            "select u.id, u.name from users u inner join orders o on o.user_id = u.id where u.active = 1 and o.total > 50 order by u.id desc limit 20",
        );
        assert!(formatted.contains("SELECT u.id, u.name\nFROM users u\nINNER JOIN orders o"));
        assert!(formatted.contains("\nWHERE u.active = 1\n  AND o.total > 50"));
        assert!(formatted.ends_with(';'));
    }

    #[test]
    fn completes_alias_qualified_columns_and_tables() {
        let mut catalog = CompletionCatalog::default();
        catalog.tables.insert(
            "users".into(),
            vec!["id".into(), "email".into(), "created_at".into()],
        );
        catalog.tables.insert(
            "orders".into(),
            vec!["id".into(), "user_id".into(), "amount".into()],
        );

        let sql = "SELECT u.em FROM users u JOIN orders o ON o.user_id = u.id";
        let cursor = "SELECT u.em".len();
        let items = complete_sql(Dialect::Postgres, sql, cursor, &catalog);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].label, "email");
        assert_eq!(items[0].kind, CompletionKind::Column);

        let from_sql = "SELECT * FROM us";
        let from_items = complete_sql(Dialect::Postgres, from_sql, from_sql.len(), &catalog);
        assert!(from_items.iter().any(|i| i.label == "users" && i.kind == CompletionKind::Table));
    }

    #[test]
    fn detects_ddl_statements_ignoring_comments_and_strings() {
        assert!(!contains_ddl_statement(
            Dialect::Postgres,
            "-- CREATE TABLE fake\nSELECT 'DROP TABLE x' FROM users;"
        ));
        assert!(contains_ddl_statement(
            Dialect::MySql,
            "SELECT 1; /* note */ ALTER TABLE users ADD COLUMN age INT;"
        ));
        assert!(contains_ddl_statement(
            Dialect::Sqlite,
            "CREATE INDEX idx_u ON users(id);"
        ));
        assert!(contains_ddl_statement(
            Dialect::Postgres,
            "COMMENT ON COLUMN users.email IS 'primary email';"
        ));
        assert!(contains_ddl_statement(
            Dialect::Postgres,
            "DO $$ BEGIN ALTER TABLE users ADD COLUMN x INT; END $$;"
        ));
        assert!(contains_ddl_statement(
            Dialect::MySql,
            "CALL migrate_users();"
        ));
        assert!(contains_ddl_statement(
            Dialect::Postgres,
            "ROLLBACK TO SAVEPOINT sp1;"
        ));
        assert!(contains_ddl_statement(
            Dialect::Postgres,
            "ABORT;"
        ));
    }

    #[test]
    fn formats_sql_preserving_trailing_line_comments_with_spaces_and_crlf() {
        let with_spaces = format_sql(Dialect::Postgres, "SELECT 1 -- keep me   \n;");
        assert!(with_spaces.contains("-- keep me"), "got: {with_spaces:?}");

        let with_crlf = format_sql(Dialect::Postgres, "SELECT 1 -- crlf comment\r\n; SELECT 2");
        assert!(with_crlf.contains("-- crlf comment"), "got: {with_crlf:?}");
        assert!(with_crlf.contains("SELECT 2;"), "got: {with_crlf:?}");
    }
}
