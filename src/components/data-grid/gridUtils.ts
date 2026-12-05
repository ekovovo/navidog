import { formatCellDisplay, type CellValue, type ResultColumn, type SortSpec } from "../../lib/native";
import type { IconName } from "../Icon";

export interface ColumnTypeVisual {
  kind: "number" | "text" | "time" | "bool" | "binary" | "json" | "other";
  icon: IconName;
  /** Tailwind text color class aligned with GPUI `type_tint`. */
  textClass: string;
}

/** Classifies a SQL column type into GPUI-aligned icon glyph and semantic tint class. */
export function classifyColumnType(dataType: string): ColumnTypeVisual {
  const ty = dataType.toLowerCase();
  if (!ty) return { kind: "other", icon: "square", textClass: "text-muted-foreground" };
  if (ty.includes("bool") || ty === "bit" || ty.startsWith("bit(")) {
    return { kind: "bool", icon: "check", textClass: "text-teal-500" };
  }
  if (ty.includes("json")) {
    return { kind: "json", icon: "braces", textClass: "text-purple-500" };
  }
  if (ty.includes("blob") || ty.includes("bytea") || ty.includes("binary") || ty.includes("varbinary")) {
    return { kind: "binary", icon: "binary", textClass: "text-yellow-500" };
  }
  if (ty.includes("date") || ty.includes("time") || ty.includes("year") || ty.includes("interval")) {
    return { kind: "time", icon: "calendar", textClass: "text-amber-500" };
  }
  if (
    ty.includes("int") ||
    ty.includes("num") ||
    ty.includes("dec") ||
    ty.includes("float") ||
    ty.includes("double") ||
    ty.includes("real") ||
    ty.includes("serial") ||
    ty.includes("money")
  ) {
    return { kind: "number", icon: "hash", textClass: "text-blue-500" };
  }
  if (
    ty.includes("char") ||
    ty.includes("text") ||
    ty.includes("uuid") ||
    ty.includes("enum") ||
    ty.includes("set") ||
    ty.includes("clob") ||
    ty.includes("xml") ||
    ty.includes("citext")
  ) {
    return { kind: "text", icon: "type", textClass: "text-emerald-500" };
  }
  return { kind: "other", icon: "square", textClass: "text-muted-foreground" };
}

export interface StagedRowVisuals {
  /** Data row indices marked for deletion. */
  deletedRows: Set<number>;
  /** Data row indices newly inserted locally. */
  insertedRows: Set<number>;
  /** Set of `"row:col"` keys with locally modified values. */
  dirtyCells: Set<string>;
}

export type CopyFormat = "tsv" | "csv" | "json" | "insert";

export function estimateColumnWidth(col: ResultColumn): number {
  const base = Math.max(Math.max(col.name.length, col.dataType.length) * 8 + 44, 100);
  const ty = col.dataType.toLowerCase();
  if (ty.includes("int") || ty.includes("bool")) return Math.min(Math.max(base, 88), 160);
  if (ty.includes("text") || ty.includes("json") || ty.includes("char")) {
    return Math.min(Math.max(base, 148), 280);
  }
  if (ty.includes("date") || ty.includes("time")) return Math.min(Math.max(base, 160), 220);
  return Math.min(base, 220);
}

export function isNumericType(dataType: string): boolean {
  const ty = dataType.toLowerCase();
  return (
    ty.includes("int") ||
    ty.includes("num") ||
    ty.includes("dec") ||
    ty.includes("float") ||
    ty.includes("double") ||
    ty.includes("real")
  );
}

export function parseInlineValue(raw: string, existing?: CellValue): CellValue {
  if (existing?.type === "int" || existing?.type === "uint") {
    const n = Number(raw);
    if (raw.trim() !== "" && Number.isInteger(n)) return { type: existing.type, value: n };
  }
  if (existing?.type === "float") {
    const n = Number(raw);
    if (raw.trim() !== "" && Number.isFinite(n)) return { type: "float", value: n };
  }
  if (existing?.type === "bool") {
    const lower = raw.trim().toLowerCase();
    if (lower === "true" || lower === "1") return { type: "bool", value: true };
    if (lower === "false" || lower === "0") return { type: "bool", value: false };
  }
  if (existing?.type === "json") {
    return { type: "json", value: raw };
  }
  return { type: "text", value: raw };
}

export function normalizeSortDirection(dir: string): "asc" | "desc" {
  return dir === "descending" || dir === "desc" ? "desc" : "asc";
}

export function toRustSortJson(sorts: SortSpec[]): string {
  return JSON.stringify(
    sorts.map((s) => ({
      column: s.column,
      direction: s.direction === "desc" ? "descending" : "ascending",
    })),
  );
}

export function buildCellText(cell: CellValue | undefined): string {
  if (!cell || cell.type === "null") return "NULL";
  return formatCellDisplay(cell);
}
