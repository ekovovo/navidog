import { t } from "nsh/i18n";
import type { IconName } from "../../components";
import type { ObjectKind } from "../../lib/native";

export interface NodeMeta {
  type:
    | "group"
    | "connection"
    | "database"
    | "schema"
    | "category"
    | "object"
    | "queries-category"
    | "saved-query";
  groupId?: string;
  connectionId?: string;
  database?: string;
  schema?: string;
  kind?: ObjectKind;
  name: string;
  dialect?: string;
  color?: string | null;
  connected?: boolean;
  count?: number;
}

export interface PendingConfirmAction {
  title: string;
  body: string;
  confirmLabel: string;
  run: () => Promise<void> | void;
}

export const OBJECT_CATEGORIES: { kind: ObjectKind; label: () => string; icon: IconName }[] = [
  { kind: "table", label: () => t("navigator.cat_tables"), icon: "table" },
  { kind: "view", label: () => t("navigator.cat_views"), icon: "eye" },
  { kind: "function", label: () => t("navigator.cat_functions"), icon: "code" },
  { kind: "procedure", label: () => t("navigator.cat_procedures"), icon: "file-code" },
  { kind: "trigger", label: () => t("navigator.cat_triggers"), icon: "zap" },
  { kind: "event", label: () => t("navigator.cat_events"), icon: "clock" },
];

export function iconForNode(meta: NodeMeta | undefined): IconName {
  if (!meta) return "database";
  switch (meta.type) {
    case "group":
      return "folder";
    case "connection":
      return meta.dialect === "postgres"
        ? "postgres"
        : meta.dialect === "sqlite"
          ? "sqlite"
          : "mysql";
    case "database":
      return "database";
    case "schema":
      return "layers";
    case "category":
      return OBJECT_CATEGORIES.find((c) => c.kind === meta.kind)?.icon ?? "table";
    case "queries-category":
      return "terminal";
    case "saved-query":
      return "file-code";
    case "object":
      switch (meta.kind) {
        case "view":
          return "eye";
        case "function":
          return "code";
        case "procedure":
          return "file-code";
        case "trigger":
          return "zap";
        case "event":
          return "clock";
        default:
          return "table";
      }
  }
}
