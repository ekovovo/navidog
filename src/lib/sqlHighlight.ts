import type { EditorDecoration, EditorToken } from "nsh/base";

const SQL_KEYWORDS = new Set([
  "SELECT", "DISTINCT", "FROM", "WHERE", "AND", "OR", "NOT", "IN", "IS", "NULL", "AS", "ON",
  "JOIN", "INNER", "LEFT", "RIGHT", "FULL", "OUTER", "CROSS", "NATURAL", "USING",
  "GROUP", "BY", "HAVING", "ORDER", "ASC", "DESC", "NULLS", "FIRST", "LAST",
  "LIMIT", "OFFSET", "FETCH", "NEXT", "ROWS", "ONLY",
  "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "REPLACE", "UPSERT", "CONFLICT", "DO", "NOTHING",
  "CREATE", "ALTER", "DROP", "TRUNCATE", "RENAME", "TO", "ADD", "COLUMN", "MODIFY", "CHANGE",
  "TABLE", "VIEW", "INDEX", "UNIQUE", "PRIMARY", "FOREIGN", "KEY", "REFERENCES", "CONSTRAINT", "CHECK", "DEFAULT",
  "TRIGGER", "FUNCTION", "PROCEDURE", "EVENT", "DATABASE", "SCHEMA", "IF", "EXISTS", "CASCADE", "RESTRICT",
  "UNION", "ALL", "INTERSECT", "EXCEPT", "WITH", "RECURSIVE", "RETURNING",
  "CASE", "WHEN", "THEN", "ELSE", "END", "BETWEEN", "LIKE", "ILIKE", "SIMILAR", "REGEXP", "RLIKE", "ESCAPE",
  "TRUE", "FALSE", "UNKNOWN", "BEGIN", "START", "TRANSACTION", "COMMIT", "ROLLBACK", "SAVEPOINT",
  "EXPLAIN", "ANALYZE", "VACUUM", "PRAGMA", "SHOW", "DESCRIBE", "DESC", "USE",
  "INT", "INTEGER", "BIGINT", "SMALLINT", "TINYINT", "FLOAT", "DOUBLE", "DECIMAL", "NUMERIC", "REAL",
  "VARCHAR", "CHAR", "TEXT", "BLOB", "BYTEA", "BOOLEAN", "BOOL", "DATE", "TIME", "TIMESTAMP", "TIMESTAMPTZ", "JSON", "JSONB", "UUID",
  "AUTO_INCREMENT", "AUTOINCREMENT", "SERIAL", "BIGSERIAL", "GENERATED", "ALWAYS", "IDENTITY", "UNSIGNED",
  "OVER", "PARTITION", "WINDOW", "FILTER", "WITHIN",
]);

const SQL_FUNCTIONS = new Set([
  "COUNT", "SUM", "AVG", "MIN", "MAX", "COALESCE", "NULLIF", "IFNULL", "NVL", "IIF",
  "CAST", "CONVERT", "EXTRACT", "DATE_TRUNC", "DATE_PART", "DATE_ADD", "DATE_SUB", "DATEDIFF", "STRFTIME",
  "NOW", "CURRENT_TIMESTAMP", "CURRENT_DATE", "CURRENT_TIME", "UNIX_TIMESTAMP", "TO_CHAR", "TO_DATE",
  "CONCAT", "CONCAT_WS", "GROUP_CONCAT", "STRING_AGG", "ARRAY_AGG", "JSON_AGG", "JSONB_AGG",
  "LOWER", "UPPER", "TRIM", "LTRIM", "RTRIM", "LENGTH", "CHAR_LENGTH", "SUBSTRING", "SUBSTR", "LEFT", "RIGHT", "INSTR", "POSITION", "SPLIT_PART",
  "ABS", "CEIL", "CEILING", "FLOOR", "ROUND", "MOD", "POWER", "SQRT", "RANDOM", "RAND",
  "ROW_NUMBER", "RANK", "DENSE_RANK", "LAG", "LEAD", "FIRST_VALUE", "LAST_VALUE", "NTILE",
  "JSON_EXTRACT", "JSON_OBJECT", "JSON_ARRAY", "JSON_VALUE", "JSONB_EXTRACT_PATH_TEXT",
]);

/**
 * Synchronous, deterministic SQL syntax highlighter returning `EditorDecoration[]`
 * with exact 0-based UTF-16 `{ line, column }` ranges.
 *
 * Avoids async built-in highlighter races on freshly opened or empty SQL editors.
 */
export function buildSqlDecorations(text: string): EditorDecoration[] {
  if (!text) return [];

  const decorations: EditorDecoration[] = [];
  const len = text.length;
  let i = 0;
  let line = 0;
  let col = 0;

  const advance = (count: number) => {
    const end = Math.min(len, i + count);
    while (i < end) {
      if (text.charCodeAt(i) === 10) {
        line++;
        col = 0;
      } else {
        col++;
      }
      i++;
    }
  };

  const pushToken = (startLine: number, startCol: number, token: EditorToken) => {
    if (line === startLine && col === startCol) return;
    decorations.push({
      range: {
        start: { line: startLine, column: startCol },
        end: { line, column: col },
      },
      token,
    });
  };

  while (i < len) {
    const ch = text.charCodeAt(i);

    // Whitespace
    if (ch <= 32) {
      advance(1);
      continue;
    }

    const startLine = line;
    const startCol = col;

    // Line comment: `-- ...` or MySQL `# ...`
    if ((ch === 45 && i + 1 < len && text.charCodeAt(i + 1) === 45) || ch === 35) {
      while (i < len && text.charCodeAt(i) !== 10) advance(1);
      pushToken(startLine, startCol, "comment");
      continue;
    }

    // Block comment: `/* ... */`
    if (ch === 47 && i + 1 < len && text.charCodeAt(i + 1) === 42) {
      advance(2);
      while (i < len) {
        if (text.charCodeAt(i) === 42 && i + 1 < len && text.charCodeAt(i + 1) === 47) {
          advance(2);
          break;
        }
        advance(1);
      }
      pushToken(startLine, startCol, "comment");
      continue;
    }

    // Single-quoted string literal `'...'`
    if (ch === 39) {
      advance(1);
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === 92 && i + 1 < len) {
          advance(2);
          continue;
        }
        if (c === 39) {
          advance(1);
          if (i < len && text.charCodeAt(i) === 39) {
            advance(1);
            continue;
          }
          break;
        }
        advance(1);
      }
      pushToken(startLine, startCol, "string");
      continue;
    }

    // Quoted identifier: `` `...` `` or `"..."`
    if (ch === 96 || ch === 34) {
      const quote = ch;
      advance(1);
      while (i < len) {
        const c = text.charCodeAt(i);
        if (c === quote) {
          advance(1);
          if (i < len && text.charCodeAt(i) === quote) {
            advance(1);
            continue;
          }
          break;
        }
        advance(1);
      }
      pushToken(startLine, startCol, "attr");
      continue;
    }

    // Numeric literal
    if (ch >= 48 && ch <= 57) {
      advance(1);
      while (i < len) {
        const c = text.charCodeAt(i);
        if (
          (c >= 48 && c <= 57) ||
          c === 46 ||
          c === 120 ||
          c === 88 ||
          (c >= 97 && c <= 102) ||
          (c >= 65 && c <= 70)
        ) {
          advance(1);
        } else {
          break;
        }
      }
      pushToken(startLine, startCol, "number");
      continue;
    }

    // Word (keyword, built-in function, or identifier)
    if (
      (ch >= 65 && ch <= 90) ||
      (ch >= 97 && ch <= 122) ||
      ch === 95
    ) {
      const wordStart = i;
      advance(1);
      while (i < len) {
        const c = text.charCodeAt(i);
        if (
          (c >= 65 && c <= 90) ||
          (c >= 97 && c <= 122) ||
          (c >= 48 && c <= 57) ||
          c === 95 ||
          c === 36
        ) {
          advance(1);
        } else {
          break;
        }
      }
      const upper = text.slice(wordStart, i).toUpperCase();
      if (SQL_KEYWORDS.has(upper)) {
        pushToken(startLine, startCol, "keyword");
      } else if (SQL_FUNCTIONS.has(upper)) {
        pushToken(startLine, startCol, "built");
      }
      continue;
    }

    advance(1);
  }

  return decorations;
}
