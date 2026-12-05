import { Icon as SetIcon } from "nsh-icon";
import {
  ALargeSmall,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Binary,
  Braces,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  Clock,
  Code,
  Columns3,
  Command,
  Copy,
  Database,
  Download,
  Ellipsis,
  Eye,
  FileCode,
  FileText,
  Folder,
  Funnel,
  Globe,
  HardDrive,
  Hash,
  Info,
  Key,
  Layers,
  LayoutGrid,
  Link,
  List,
  LoaderCircle,
  Lock,
  LockOpen,
  Minus,
  Monitor,
  Moon,
  Palette,
  PanelLeft,
  PanelRight,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Server,
  Settings,
  Shield,
  Sparkles,
  Square,
  Sun,
  Table2,
  Terminal,
  Trash2,
  TriangleAlert,
  WrapText,
  Wrench,
  X,
  Zap,
} from "nsh-icon-lucide";

export type IconName =
  | "database"
  | "table"
  | "eye"
  | "code"
  | "terminal"
  | "plus"
  | "minus"
  | "x"
  | "check"
  | "chevron-right"
  | "chevron-down"
  | "chevron-left"
  | "chevron-up"
  | "search"
  | "filter"
  | "play"
  | "square"
  | "refresh"
  | "loader"
  | "save"
  | "arrow-left"
  | "arrow-right"
  | "settings"
  | "sidebar-left"
  | "sidebar-right"
  | "key"
  | "link"
  | "trash"
  | "edit"
  | "copy"
  | "folder"
  | "file-code"
  | "sparkles"
  | "wrench"
  | "info"
  | "alert-triangle"
  | "check-circle"
  | "download"
  | "arrow-up"
  | "arrow-down"
  | "command"
  | "zap"
  | "layers"
  | "lock"
  | "unlock"
  | "clock"
  | "list"
  | "layout-grid"
  | "more-horizontal"
  | "shield"
  | "sun"
  | "moon"
  | "monitor"
  | "globe"
  | "palette"
  | "wrap-text"
  | "hash"
  | "type"
  | "calendar"
  | "binary"
  | "braces"
  | "columns"
  | "file-text"
  | "mysql"
  | "postgres"
  | "sqlite";

const LUCIDE_MAP: Record<IconName, string> = {
  database: Database,
  table: Table2,
  eye: Eye,
  code: Code,
  terminal: Terminal,
  plus: Plus,
  minus: Minus,
  x: X,
  check: Check,
  "chevron-right": ChevronRight,
  "chevron-down": ChevronDown,
  "chevron-left": ChevronLeft,
  "chevron-up": ChevronUp,
  search: Search,
  filter: Funnel,
  play: Play,
  square: Square,
  refresh: RefreshCw,
  loader: LoaderCircle,
  save: Save,
  "arrow-left": ArrowLeft,
  "arrow-right": ArrowRight,
  settings: Settings,
  "sidebar-left": PanelLeft,
  "sidebar-right": PanelRight,
  key: Key,
  link: Link,
  trash: Trash2,
  edit: Pencil,
  copy: Copy,
  folder: Folder,
  "file-code": FileCode,
  sparkles: Sparkles,
  wrench: Wrench,
  info: Info,
  "alert-triangle": TriangleAlert,
  "check-circle": CircleCheck,
  download: Download,
  "arrow-up": ArrowUp,
  "arrow-down": ArrowDown,
  command: Command,
  zap: Zap,
  layers: Layers,
  lock: Lock,
  unlock: LockOpen,
  clock: Clock,
  list: List,
  "layout-grid": LayoutGrid,
  "more-horizontal": Ellipsis,
  shield: Shield,
  sun: Sun,
  moon: Moon,
  monitor: Monitor,
  globe: Globe,
  palette: Palette,
  "wrap-text": WrapText,
  hash: Hash,
  type: ALargeSmall,
  calendar: Calendar,
  binary: Binary,
  braces: Braces,
  columns: Columns3,
  "file-text": FileText,
  // Distinct database engine glyphs drawn from Lucide
  mysql: Database,
  postgres: Server,
  sqlite: HardDrive,
};

export type IconTone =
  | "foreground"
  | "muted-foreground"
  | "primary"
  | "primary-foreground"
  | "destructive"
  | "success"
  | "warning";

const TONE_CLASS: Record<IconTone, string> = {
  foreground: "text-foreground",
  "muted-foreground": "text-muted-foreground",
  primary: "text-primary",
  "primary-foreground": "text-primary-foreground",
  destructive: "text-destructive",
  success: "text-success",
  warning: "text-warning",
};

export interface IconProps {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  tone?: IconTone;
  color?: string;
  label?: string;
  class?: string;
}

/**
 * Vector icon backed by `nsh-icon` + `nsh-icon-lucide`.
 * Tints via theme tokens (`tone`, `color`, or a `text-*` class override).
 */
export function Icon(props: IconProps) {
  const iconSrc = () => LUCIDE_MAP[props.name] ?? Database;
  const classes = () => {
    const extra = props.class ?? "";
    if (props.color) return `text-[${props.color}] ${extra}`.trim();
    if (!props.tone && /\btext-/.test(extra)) return extra;
    return `${TONE_CLASS[props.tone ?? "foreground"]} ${extra}`.trim();
  };
  return (
    <SetIcon
      icon={iconSrc()}
      size={props.size ?? 15}
      strokeWidth={props.strokeWidth ?? 1.85}
      label={props.label}
      class={classes()}
    />
  );
}
