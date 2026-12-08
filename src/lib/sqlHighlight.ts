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

const STATE_NORMAL = 0;
const STATE_BLOCK_COMMENT = 1;
const STATE_SINGLE_QUOTE = 2;
const STATE_DOUBLE_QUOTE = 3;
const STATE_BACKTICK = 4;

interface LineToken {
  startCol: number;
  endCol: number;
  token: EditorToken;
}

interface LineLexResult {
  tokens: LineToken[];
  stateOut: number;
}

function lexSqlLine(line: string, stateIn: number): LineLexResult {
  const len = line.length;
  const tokens: LineToken[] = [];
  let i = 0;
  let state = stateIn;

  while (i < len) {
    if (state === STATE_BLOCK_COMMENT) {
      const startCol = i;
      while (i < len) {
        if (line.charCodeAt(i) === 42 && i + 1 < len && line.charCodeAt(i + 1) === 47) {
          i += 2;
          state = STATE_NORMAL;
          break;
        }
        i++;
      }
      if (i > startCol) tokens.push({ startCol, endCol: i, token: "comment" });
      continue;
    }

    if (state === STATE_SINGLE_QUOTE) {
      const startCol = i;
      while (i < len) {
        const c = line.charCodeAt(i);
        if (c === 92 && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === 39) {
          i++;
          if (i < len && line.charCodeAt(i) === 39) {
            i++;
            continue;
          }
          state = STATE_NORMAL;
          break;
        }
        i++;
      }
      if (i > startCol) tokens.push({ startCol, endCol: i, token: "string" });
      continue;
    }

    if (state === STATE_DOUBLE_QUOTE || state === STATE_BACKTICK) {
      const quote = state === STATE_DOUBLE_QUOTE ? 34 : 96;
      const startCol = i;
      while (i < len) {
        const c = line.charCodeAt(i);
        if (c === quote) {
          i++;
          if (i < len && line.charCodeAt(i) === quote) {
            i++;
            continue;
          }
          state = STATE_NORMAL;
          break;
        }
        i++;
      }
      if (i > startCol) tokens.push({ startCol, endCol: i, token: "attr" });
      continue;
    }

    const ch = line.charCodeAt(i);

    // Whitespace
    if (ch <= 32) {
      i++;
      continue;
    }

    const startCol = i;

    // Line comment: `-- ...` or MySQL `# ...`
    if ((ch === 45 && i + 1 < len && line.charCodeAt(i + 1) === 45) || ch === 35) {
      i = len;
      tokens.push({ startCol, endCol: i, token: "comment" });
      break;
    }

    // Block comment: `/* ... */`
    if (ch === 47 && i + 1 < len && line.charCodeAt(i + 1) === 42) {
      i += 2;
      state = STATE_BLOCK_COMMENT;
      while (i < len) {
        if (line.charCodeAt(i) === 42 && i + 1 < len && line.charCodeAt(i + 1) === 47) {
          i += 2;
          state = STATE_NORMAL;
          break;
        }
        i++;
      }
      tokens.push({ startCol, endCol: i, token: "comment" });
      continue;
    }

    // Single-quoted string literal `'...'`
    if (ch === 39) {
      i++;
      state = STATE_SINGLE_QUOTE;
      while (i < len) {
        const c = line.charCodeAt(i);
        if (c === 92 && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === 39) {
          i++;
          if (i < len && line.charCodeAt(i) === 39) {
            i++;
            continue;
          }
          state = STATE_NORMAL;
          break;
        }
        i++;
      }
      tokens.push({ startCol, endCol: i, token: "string" });
      continue;
    }

    // Quoted identifier: `` `...` `` or `"..."`
    if (ch === 96 || ch === 34) {
      const quote = ch;
      i++;
      state = ch === 34 ? STATE_DOUBLE_QUOTE : STATE_BACKTICK;
      while (i < len) {
        const c = line.charCodeAt(i);
        if (c === quote) {
          i++;
          if (i < len && line.charCodeAt(i) === quote) {
            i++;
            continue;
          }
          state = STATE_NORMAL;
          break;
        }
        i++;
      }
      tokens.push({ startCol, endCol: i, token: "attr" });
      continue;
    }

    // Numeric literal
    if (ch >= 48 && ch <= 57) {
      i++;
      while (i < len) {
        const c = line.charCodeAt(i);
        if (
          (c >= 48 && c <= 57) ||
          c === 46 ||
          c === 120 ||
          c === 88 ||
          (c >= 97 && c <= 102) ||
          (c >= 65 && c <= 70)
        ) {
          i++;
        } else {
          break;
        }
      }
      tokens.push({ startCol, endCol: i, token: "number" });
      continue;
    }

    // Word (keyword, built-in function, or identifier)
    if ((ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122) || ch === 95) {
      i++;
      while (i < len) {
        const c = line.charCodeAt(i);
        if (
          (c >= 65 && c <= 90) ||
          (c >= 97 && c <= 122) ||
          (c >= 48 && c <= 57) ||
          c === 95 ||
          c === 36
        ) {
          i++;
        } else {
          break;
        }
      }
      const upper = line.slice(startCol, i).toUpperCase();
      if (SQL_KEYWORDS.has(upper)) {
        tokens.push({ startCol, endCol: i, token: "keyword" });
      } else if (SQL_FUNCTIONS.has(upper)) {
        tokens.push({ startCol, endCol: i, token: "built" });
      }
      continue;
    }

    i++;
  }

  return { tokens, stateOut: state };
}

function lineTokensToDecorations(lineIdx: number, tokens: LineToken[]): EditorDecoration[] {
  const out: EditorDecoration[] = new Array(tokens.length);
  for (let idx = 0; idx < tokens.length; idx++) {
    const t = tokens[idx]!;
    out[idx] = {
      range: {
        start: { line: lineIdx, column: t.startCol },
        end: { line: lineIdx, column: t.endCol },
      },
      token: t.token,
    };
  }
  return out;
}

/**
 * Stateful line-cached SQL highlighter for a single `CodeEditor` instance.
 * Only re-lexes edited lines and any following lines whose multiline state changed.
 */
export function createSqlHighlighter(): (text: string) => EditorDecoration[] {
  let prevText = "";
  let prevLines: string[] = [];
  let prevStatesIn: number[] = [];
  let prevStatesOut: number[] = [];
  let prevLineTokens: LineToken[][] = [];
  let prevLineDecs: EditorDecoration[][] = [];
  let prevResult: EditorDecoration[] = [];

  return (text: string): EditorDecoration[] => {
    if (!text) {
      prevText = "";
      prevLines = [];
      prevStatesIn = [];
      prevStatesOut = [];
      prevLineTokens = [];
      prevLineDecs = [];
      prevResult = [];
      return prevResult;
    }
    if (text === prevText) {
      return prevResult;
    }

    const nextLines = text.split("\n");
    const lineCount = nextLines.length;
    const prevCount = prevLines.length;

    // Locate unchanged prefix and suffix line counts.
    let prefix = 0;
    const minLen = Math.min(lineCount, prevCount);
    while (prefix < minLen && nextLines[prefix] === prevLines[prefix]) {
      prefix++;
    }

    let suffix = 0;
    while (
      suffix < minLen - prefix &&
      nextLines[lineCount - 1 - suffix] === prevLines[prevCount - 1 - suffix]
    ) {
      suffix++;
    }

    const nextStatesIn = new Array<number>(lineCount);
    const nextStatesOut = new Array<number>(lineCount);
    const nextLineTokens = new Array<LineToken[]>(lineCount);
    const nextLineDecs = new Array<EditorDecoration[]>(lineCount);

    // Copy unchanged prefix directly.
    for (let l = 0; l < prefix; l++) {
      nextStatesIn[l] = prevStatesIn[l]!;
      nextStatesOut[l] = prevStatesOut[l]!;
      nextLineTokens[l] = prevLineTokens[l]!;
      nextLineDecs[l] = prevLineDecs[l]!;
    }

    let state = prefix > 0 ? prevStatesOut[prefix - 1]! : STATE_NORMAL;
    const suffixStartNext = lineCount - suffix;
    const lineDelta = lineCount - prevCount;

    let l = prefix;
    while (l < lineCount) {
      if (l >= suffixStartNext) {
        const oldIdx = l - lineDelta;
        if (prevStatesIn[oldIdx] === state) {
          // Multiline lexer state converged; reuse all remaining cached lines.
          for (let k = l; k < lineCount; k++) {
            const src = k - lineDelta;
            nextStatesIn[k] = prevStatesIn[src]!;
            nextStatesOut[k] = prevStatesOut[src]!;
            nextLineTokens[k] = prevLineTokens[src]!;
            nextLineDecs[k] =
              lineDelta === 0
                ? prevLineDecs[src]!
                : lineTokensToDecorations(k, prevLineTokens[src]!);
          }
          break;
        }
      }

      nextStatesIn[l] = state;
      const res = lexSqlLine(nextLines[l]!, state);
      nextStatesOut[l] = res.stateOut;
      nextLineTokens[l] = res.tokens;
      nextLineDecs[l] = lineTokensToDecorations(l, res.tokens);
      state = res.stateOut;
      l++;
    }

    // Flatten line decorations into a single array.
    let total = 0;
    for (let i = 0; i < lineCount; i++) total += nextLineDecs[i]!.length;
    const flat = new Array<EditorDecoration>(total);
    let cursor = 0;
    for (let i = 0; i < lineCount; i++) {
      const decs = nextLineDecs[i]!;
      for (let j = 0; j < decs.length; j++) {
        flat[cursor++] = decs[j]!;
      }
    }

    prevText = text;
    prevLines = nextLines;
    prevStatesIn = nextStatesIn;
    prevStatesOut = nextStatesOut;
    prevLineTokens = nextLineTokens;
    prevLineDecs = nextLineDecs;
    prevResult = flat;
    return flat;
  };
}

const defaultHighlighter = createSqlHighlighter();

/**
 * Synchronous, deterministic SQL syntax highlighter returning `EditorDecoration[]`
 * with exact 0-based UTF-16 `{ line, column }` ranges.
 *
 * Avoids async built-in highlighter races on freshly opened or empty SQL editors.
 */
export function buildSqlDecorations(text: string): EditorDecoration[] {
  return defaultHighlighter(text);
}
