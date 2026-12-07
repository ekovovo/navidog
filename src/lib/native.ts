import {
  NavidogConfig,
  NavidogDataset,
  NavidogDb,
  NavidogSchema,
  NavidogSql,
} from "navidog-native";

export type Dialect = "mysql" | "mariadb" | "postgres" | "sqlite";
export type SslMode = "disable" | "prefer" | "require" | "verify-ca" | "verify-full";
export type SshAuthMethod = "password" | "privateKey";
export type ObjectKind = "table" | "view" | "function" | "procedure" | "trigger" | "event";
export type MaintenanceAction =
  | "analyze"
  | "optimize"
  | "check"
  | "repair"
  | "vacuum"
  | "reindex"
  | "integrityCheck";

export interface SslConfig {
  enabled: boolean;
  mode: SslMode;
  caCertPath?: string | null;
  clientCertPath?: string | null;
  clientKeyPath?: string | null;
}

export interface SshConfig {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  privateKeyPath?: string | null;
  saveSecret: boolean;
}

export interface ConnectionConfig {
  id: string;
  name: string;
  dialect: Dialect;
  groupId?: string | null;
  color?: string | null;
  host: string;
  port: number;
  username: string;
  database?: string | null;
  sqlitePath?: string | null;
  savePassword: boolean;
  connectTimeoutSecs: number;
  readTimeoutSecs: number;
  charset?: string | null;
  extraParams: Record<string, string>;
  ssl: SslConfig;
  ssh: SshConfig;
  notes?: string | null;
}

export interface ConnectionGroup {
  id: string;
  name: string;
  parentId?: string | null;
  collapsed?: boolean;
}

export interface SqlSnippet {
  id: string;
  title: string;
  dialect?: Dialect | null;
  tags: string[];
  body: string;
}

export interface AppDataStore {
  groups: ConnectionGroup[];
  connections: ConnectionConfig[];
  snippets: SqlSnippet[];
}

export interface SqlHistoryEntry {
  id: string;
  connectionId: string;
  connectionName: string;
  database?: string | null;
  dialect: Dialect;
  sql: string;
  executedAt: string;
  elapsedMs: number;
  rowsAffected?: number | null;
  error?: string | null;
}

export interface VaultStatus {
  mode: "machine" | "master";
  locked: boolean;
  secretCount: number;
}

export interface ConnectionStatusResult {
  ok: boolean;
  version: string;
  latencyMs: number;
  dialect: Dialect;
}

export type CellValue =
  | { type: "null" }
  | { type: "bool"; value: boolean }
  | { type: "int"; value: number }
  | { type: "uint"; value: number }
  | { type: "float"; value: number }
  | { type: "text"; value: string }
  | { type: "bytes"; value: number[] }
  | { type: "json"; value: string };

export interface DatabaseInfo {
  name: string;
  charset?: string | null;
  collation?: string | null;
}

export interface SchemaInfo {
  name: string;
  owner?: string | null;
}

export interface ObjectSummary {
  name: string;
  kind: ObjectKind;
  schema?: string | null;
  rowCount?: number | null;
  dataLength?: number | null;
  engine?: string | null;
  comment?: string | null;
  updatedAt?: string | null;
}

export interface ColumnInfo {
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
  autoIncrement: boolean;
  defaultValue?: string | null;
  comment?: string | null;
  ordinal: number;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
  method?: string | null;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  refSchema?: string | null;
  refTable: string;
  refColumns: string[];
  onUpdate?: string | null;
  onDelete?: string | null;
}

export interface CheckConstraintInfo {
  name: string;
  expression: string;
}

export interface TriggerInfo {
  name: string;
  timing: string;
  event: string;
  body: string;
}

export interface TableMetadata {
  dialect: Dialect;
  database?: string | null;
  schema?: string | null;
  name: string;
  engine?: string | null;
  charset?: string | null;
  collation?: string | null;
  comment?: string | null;
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  checks: CheckConstraintInfo[];
  triggers: TriggerInfo[];
}

export interface SortSpec {
  column: string;
  direction: "asc" | "desc";
}

export type FilterOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "startsWith"
  | "endsWith"
  | "isNull"
  | "isNotNull"
  | "in";

export interface FilterCondition {
  column: string;
  operator: FilterOperator;
  value?: string | null;
}

export interface TableReadRequest {
  database?: string | null;
  schema?: string | null;
  table: string;
  page: number;
  pageSize: number;
  rawWhere?: string | null;
  filters: FilterCondition[];
  filterCombinator: "and" | "or";
  sorts: SortSpec[];
}

export interface ResultColumn {
  name: string;
  dataType: string;
  primaryKey: boolean;
  foreignKey: boolean;
  nullable: boolean;
  comment?: string | null;
}

export interface PageResult {
  datasetId: number;
  columns: ResultColumn[];
  rowCount: number;
  totalRows?: number | null;
  elapsedMs: number;
  executedSql: string;
}

export interface DatasetStats {
  rev: number;
  rowCount: number;
  baseRowCount: number;
  pendingChanges: number;
  deletedCount: number;
  insertedCount: number;
  dirtyCellCount: number;
}

export interface DatasetCellDetail {
  kind: "null" | "bool" | "int" | "uint" | "float" | "text" | "json" | "bytes";
  text: string;
  bytes?: number[];
}

export interface DatasetRowSnapshot {
  rowIndex: number;
  values: CellValue[];
  /** Exact edit text. Integers are decimal strings, not JavaScript numbers. */
  texts: string[];
  originalValues?: CellValue[] | null;
  dirtyColumns: number[];
  deleted: boolean;
}

export type RowChange =
  | { kind: "insert"; values: Record<string, CellValue> }
  | { kind: "update"; key: Record<string, CellValue>; changes: Record<string, CellValue> }
  | { kind: "delete"; key: Record<string, CellValue> };

export interface QueryResultSet {
  datasetId?: number | null;
  statement: string;
  columns: ResultColumn[];
  rowCount: number;
  affectedRows: number;
  elapsedMs: number;
  message: string;
  editableTable?: string | null;
  editableSchema?: string | null;
}

export interface QueryExecution {
  results: QueryResultSet[];
  totalElapsedMs: number;
}

export interface MaintenanceOutput {
  action: MaintenanceAction;
  sql: string;
  succeeded: boolean;
  lines: string[];
  elapsedMs: number;
}

export interface SqlStatement {
  text: string;
  start: number;
  end: number;
}

export interface CompletionItem {
  label: string;
  insertText: string;
  kind: "table" | "column" | "keyword" | "function";
  detail?: string | null;
}

export interface ColumnDraft {
  originalName?: string | null;
  name: string;
  dataType: string;
  nullable: boolean;
  primaryKey: boolean;
  autoIncrement: boolean;
  defaultValue?: string | null;
  comment?: string | null;
}

export interface TableDraft {
  dialect: Dialect;
  database?: string | null;
  schema?: string | null;
  name: string;
  engine?: string | null;
  charset?: string | null;
  collation?: string | null;
  comment?: string | null;
  columns: ColumnDraft[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  checks: CheckConstraintInfo[];
  triggers: TriggerInfo[];
}

export interface SchemaDiffPlan {
  statements: string[];
  requiresRebuild: boolean;
  warnings: string[];
}

export function formatCellDisplay(cell: CellValue): string {
  switch (cell.type) {
    case "null":
      return "NULL";
    case "bool":
      return cell.value ? "true" : "false";
    case "int":
    case "uint":
    case "float":
      return String(cell.value);
    case "text":
    case "json":
      return cell.value;
    case "bytes": {
      const hex = cell.value
        .slice(0, 24)
        .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
        .join(" ");
      return cell.value.length > 24
        ? `0x${hex}… (${cell.value.length} B)`
        : `0x${hex}`;
    }
  }
}

export interface SavedQueryFile {
  name: string;
  size: number;
  modifiedAtMs?: number | null;
  path: string;
}

export function parseCellFromInput(input: string, existing?: CellValue): CellValue {
  if (existing?.type === "int" || existing?.type === "uint") {
    const n = Number(input);
    if (Number.isInteger(n)) return { type: existing.type, value: n };
  }
  if (existing?.type === "float") {
    const n = Number(input);
    if (Number.isFinite(n)) return { type: "float", value: n };
  }
  if (existing?.type === "bool") {
    const lower = input.trim().toLowerCase();
    if (lower === "true" || lower === "1") return { type: "bool", value: true };
    if (lower === "false" || lower === "0") return { type: "bool", value: false };
  }
  return { type: "text", value: input };
}

/** Typed wrapper around the Rust `navidog-native` module. */
export const nativeApi = {
  loadStore(): AppDataStore {
    return JSON.parse(NavidogConfig.loadStore()) as AppDataStore;
  },
  saveConnection(
    config: ConnectionConfig,
    dbPassword?: string | null,
    sshSecret?: string | null,
  ): ConnectionConfig {
    return JSON.parse(
      NavidogConfig.saveConnection(
        JSON.stringify(config),
        dbPassword ?? null,
        sshSecret ?? null,
      ),
    ) as ConnectionConfig;
  },
  deleteConnection(id: string): boolean {
    return NavidogConfig.deleteConnection(id);
  },
  saveGroup(group: ConnectionGroup): ConnectionGroup {
    return JSON.parse(NavidogConfig.saveGroup(JSON.stringify(group))) as ConnectionGroup;
  },
  deleteGroup(id: string): boolean {
    return NavidogConfig.deleteGroup(id);
  },
  parseUri(uri: string): { config: ConnectionConfig; password?: string | null } {
    return JSON.parse(NavidogConfig.parseUri(uri)) as {
      config: ConnectionConfig;
      password?: string | null;
    };
  },
  hasSavedPassword(connectionId: string): boolean {
    return NavidogConfig.hasSavedPassword(connectionId);
  },
  vaultStatus(): VaultStatus {
    return JSON.parse(NavidogConfig.vaultStatus()) as VaultStatus;
  },
  unlockVault(password: string): VaultStatus {
    return JSON.parse(NavidogConfig.unlockVault(password)) as VaultStatus;
  },
  lockVault(): VaultStatus {
    return JSON.parse(NavidogConfig.lockVault()) as VaultStatus;
  },
  setMasterPassword(newPassword: string, currentPassword?: string | null): VaultStatus {
    return JSON.parse(
      NavidogConfig.setMasterPassword(newPassword, currentPassword ?? null),
    ) as VaultStatus;
  },
  clearMasterPassword(currentPassword?: string | null): VaultStatus {
    return JSON.parse(
      NavidogConfig.clearMasterPassword(currentPassword ?? null),
    ) as VaultStatus;
  },
  listHistory(limit = 100): SqlHistoryEntry[] {
    return JSON.parse(NavidogConfig.listHistory(limit)) as SqlHistoryEntry[];
  },
  clearHistory(): void {
    NavidogConfig.clearHistory();
  },
  saveSnippet(snippet: SqlSnippet): SqlSnippet {
    return JSON.parse(NavidogConfig.saveSnippet(JSON.stringify(snippet))) as SqlSnippet;
  },
  deleteSnippet(id: string): boolean {
    return NavidogConfig.deleteSnippet(id);
  },
  listSavedQueries(
    connectionId: string,
    database: string,
    schema?: string | null,
  ): SavedQueryFile[] {
    return JSON.parse(
      NavidogConfig.listSavedQueries(connectionId, database, schema ?? null),
    ) as SavedQueryFile[];
  },
  readSavedQuery(
    connectionId: string,
    database: string,
    name: string,
    schema?: string | null,
  ): string {
    return NavidogConfig.readSavedQuery(connectionId, database, schema ?? null, name);
  },
  saveSavedQuery(
    connectionId: string,
    database: string,
    name: string,
    sql: string,
    schema?: string | null,
  ): SavedQueryFile {
    return JSON.parse(
      NavidogConfig.saveSavedQuery(connectionId, database, schema ?? null, name, sql),
    ) as SavedQueryFile;
  },
  deleteSavedQuery(
    connectionId: string,
    database: string,
    name: string,
    schema?: string | null,
  ): void {
    NavidogConfig.deleteSavedQuery(connectionId, database, schema ?? null, name);
  },
  renameSavedQuery(
    connectionId: string,
    database: string,
    oldName: string,
    newName: string,
    schema?: string | null,
  ): SavedQueryFile {
    return JSON.parse(
      NavidogConfig.renameSavedQuery(connectionId, database, schema ?? null, oldName, newName),
    ) as SavedQueryFile;
  },
  duplicateSavedQuery(
    connectionId: string,
    database: string,
    name: string,
    schema?: string | null,
  ): SavedQueryFile {
    return JSON.parse(
      NavidogConfig.duplicateSavedQuery(connectionId, database, schema ?? null, name),
    ) as SavedQueryFile;
  },

  async testConnection(
    config: ConnectionConfig,
    dbPassword?: string | null,
    sshSecret?: string | null,
  ): Promise<ConnectionStatusResult> {
    const raw = await NavidogDb.testConnection(
      JSON.stringify(config),
      dbPassword ?? null,
      sshSecret ?? null,
    );
    return JSON.parse(raw) as ConnectionStatusResult;
  },
  async connect(
    connectionId: string,
    dbPassword?: string | null,
    sshSecret?: string | null,
  ): Promise<ConnectionStatusResult> {
    const raw = await NavidogDb.connect(
      connectionId,
      dbPassword ?? null,
      sshSecret ?? null,
    );
    return JSON.parse(raw) as ConnectionStatusResult;
  },
  disconnect(connectionId: string): boolean {
    return NavidogDb.disconnect(connectionId);
  },
  isConnected(connectionId: string): boolean {
    return NavidogDb.isConnected(connectionId);
  },
  async listDatabases(connectionId: string): Promise<DatabaseInfo[]> {
    return JSON.parse(await NavidogDb.listDatabases(connectionId)) as DatabaseInfo[];
  },
  async listSchemas(connectionId: string, database?: string | null): Promise<SchemaInfo[]> {
    return JSON.parse(
      await NavidogDb.listSchemas(connectionId, database ?? null),
    ) as SchemaInfo[];
  },
  async listObjects(
    connectionId: string,
    kind: ObjectKind,
    database?: string | null,
    schema?: string | null,
  ): Promise<ObjectSummary[]> {
    return JSON.parse(
      await NavidogDb.listObjects(connectionId, database ?? null, schema ?? null, kind),
    ) as ObjectSummary[];
  },
  async describeTable(
    connectionId: string,
    table: string,
    database?: string | null,
    schema?: string | null,
  ): Promise<TableMetadata> {
    return JSON.parse(
      await NavidogDb.describeTable(connectionId, database ?? null, schema ?? null, table),
    ) as TableMetadata;
  },
  async objectDdl(
    connectionId: string,
    kind: ObjectKind,
    name: string,
    database?: string | null,
    schema?: string | null,
  ): Promise<string> {
    return NavidogDb.objectDdl(
      connectionId,
      database ?? null,
      schema ?? null,
      kind,
      name,
    );
  },
  async readPage(connectionId: string, request: TableReadRequest): Promise<PageResult> {
    return JSON.parse(
      await NavidogDb.readPage(connectionId, JSON.stringify(request)),
    ) as PageResult;
  },
  previewChanges(
    dialect: Dialect,
    schema: string | null | undefined,
    table: string,
    changes: RowChange[],
  ): string[] {
    return JSON.parse(
      NavidogDb.previewChanges(dialect, schema ?? null, table, JSON.stringify(changes)),
    ) as string[];
  },
  previewDatasetChanges(
    datasetId: number,
    dialect: Dialect,
    schema: string | null | undefined,
    table: string,
  ): string[] {
    return JSON.parse(
      NavidogDb.previewDatasetChanges(datasetId, dialect, schema ?? null, table),
    ) as string[];
  },
  async applyChanges(
    connectionId: string,
    table: string,
    changes: RowChange[],
    database?: string | null,
    schema?: string | null,
  ): Promise<string[]> {
    return JSON.parse(
      await NavidogDb.applyChanges(
        connectionId,
        database ?? null,
        schema ?? null,
        table,
        JSON.stringify(changes),
      ),
    ) as string[];
  },
  async applyDatasetChanges(
    connectionId: string,
    datasetId: number,
    table: string,
    database?: string | null,
    schema?: string | null,
  ): Promise<string[]> {
    return JSON.parse(
      await NavidogDb.applyDatasetChanges(
        connectionId,
        datasetId,
        database ?? null,
        schema ?? null,
        table,
      ),
    ) as string[];
  },
  disposeDataset(datasetId: number): boolean {
    return NavidogDataset.dispose(datasetId);
  },
  datasetStats(datasetId: number): DatasetStats {
    return JSON.parse(NavidogDataset.stats(datasetId)) as DatasetStats;
  },
  getDatasetCell(datasetId: number, row: number, col: number): CellValue | null {
    return JSON.parse(NavidogDataset.getCell(datasetId, row, col)) as CellValue | null;
  },
  getDatasetCellDetail(datasetId: number, row: number, col: number): DatasetCellDetail | null {
    return JSON.parse(
      NavidogDataset.getCellDetail(datasetId, row, col),
    ) as DatasetCellDetail | null;
  },
  getDatasetRowSnapshot(datasetId: number, row: number): DatasetRowSnapshot | null {
    return JSON.parse(
      NavidogDataset.getRowSnapshot(datasetId, row),
    ) as DatasetRowSnapshot | null;
  },
  setDatasetCell(datasetId: number, row: number, col: number, value: CellValue): DatasetStats {
    return JSON.parse(
      NavidogDataset.setCell(datasetId, row, col, JSON.stringify(value)),
    ) as DatasetStats;
  },
  setDatasetCellInput(datasetId: number, row: number, col: number, text: string): DatasetStats {
    return JSON.parse(NavidogDataset.setCellInput(datasetId, row, col, text)) as DatasetStats;
  },
  addDatasetRow(datasetId: number): DatasetStats {
    return JSON.parse(NavidogDataset.addRow(datasetId)) as DatasetStats;
  },
  duplicateDatasetRow(datasetId: number, row: number): DatasetStats {
    return JSON.parse(NavidogDataset.duplicateRow(datasetId, row)) as DatasetStats;
  },
  deleteDatasetRows(datasetId: number, rows: number[], toggle = false): DatasetStats {
    return JSON.parse(NavidogDataset.deleteRows(datasetId, rows, toggle)) as DatasetStats;
  },
  discardDatasetChanges(datasetId: number): DatasetStats {
    return JSON.parse(NavidogDataset.discardChanges(datasetId)) as DatasetStats;
  },
  pasteDatasetTsv(
    datasetId: number,
    text: string,
    anchorRow: number,
    anchorCol: number,
    displayToOrig: number[],
    treatNullLiteral = true,
  ): DatasetStats {
    return JSON.parse(
      NavidogDataset.pasteTsv(
        datasetId,
        text,
        anchorRow,
        anchorCol,
        displayToOrig,
        treatNullLiteral,
      ),
    ) as DatasetStats;
  },
  formatDatasetSelection(
    datasetId: number,
    format: "tsv" | "csv" | "json" | "insert",
    rows: number[],
    cols: number[],
    dialect: Dialect,
    table: string,
  ): string {
    return NavidogDataset.formatSelection(datasetId, format, rows, cols, dialect, table);
  },
  async executeSql(
    connectionId: string,
    sql: string,
    database?: string | null,
  ): Promise<QueryExecution> {
    return JSON.parse(
      await NavidogDb.executeSql(connectionId, database ?? null, sql),
    ) as QueryExecution;
  },
  async explainSql(
    connectionId: string,
    sql: string,
    database?: string | null,
  ): Promise<QueryResultSet> {
    return JSON.parse(
      await NavidogDb.explainSql(connectionId, database ?? null, sql),
    ) as QueryResultSet;
  },
  beginTx(connectionId: string): Promise<void> {
    return NavidogDb.beginTx(connectionId);
  },
  commitTx(connectionId: string): Promise<void> {
    return NavidogDb.commitTx(connectionId);
  },
  rollbackTx(connectionId: string): Promise<void> {
    return NavidogDb.rollbackTx(connectionId);
  },
  async maintainTable(
    connectionId: string,
    table: string,
    action: MaintenanceAction,
    database?: string | null,
    schema?: string | null,
  ): Promise<MaintenanceOutput> {
    return JSON.parse(
      await NavidogDb.maintainTable(
        connectionId,
        database ?? null,
        schema ?? null,
        table,
        action,
      ),
    ) as MaintenanceOutput;
  },
  createDatabase(
    connectionId: string,
    name: string,
    charset?: string | null,
    collation?: string | null,
  ): Promise<void> {
    return NavidogDb.createDatabase(
      connectionId,
      name,
      charset ?? null,
      collation ?? null,
    );
  },
  createSchema(
    connectionId: string,
    name: string,
    database?: string | null,
    owner?: string | null,
  ): Promise<void> {
    return NavidogDb.createSchema(
      connectionId,
      database ?? null,
      name,
      owner ?? null,
    );
  },
  dropObject(
    connectionId: string,
    kind: ObjectKind,
    name: string,
    database?: string | null,
    schema?: string | null,
  ): Promise<void> {
    return NavidogDb.dropObject(
      connectionId,
      database ?? null,
      schema ?? null,
      kind,
      name,
    );
  },
  renameObject(
    connectionId: string,
    kind: ObjectKind,
    oldName: string,
    newName: string,
    database?: string | null,
    schema?: string | null,
  ): Promise<void> {
    return NavidogDb.renameObject(
      connectionId,
      database ?? null,
      schema ?? null,
      kind,
      oldName,
      newName,
    );
  },
  duplicateTable(
    connectionId: string,
    source: string,
    target: string,
    withData: boolean,
    database?: string | null,
    schema?: string | null,
  ): Promise<void> {
    return NavidogDb.duplicateTable(
      connectionId,
      database ?? null,
      schema ?? null,
      source,
      target,
      withData,
    );
  },
  truncateTable(
    connectionId: string,
    table: string,
    database?: string | null,
    schema?: string | null,
  ): Promise<void> {
    return NavidogDb.truncateTable(
      connectionId,
      database ?? null,
      schema ?? null,
      table,
    );
  },
  emptyTable(
    connectionId: string,
    table: string,
    database?: string | null,
    schema?: string | null,
  ): Promise<void> {
    return NavidogDb.emptyTable(
      connectionId,
      database ?? null,
      schema ?? null,
      table,
    );
  },

  splitStatements(dialect: Dialect, sql: string): SqlStatement[] {
    return JSON.parse(NavidogSql.splitStatements(dialect, sql)) as SqlStatement[];
  },
  statementAtOffset(dialect: Dialect, sql: string, offset: number): SqlStatement | null {
    return JSON.parse(
      NavidogSql.statementAtOffset(dialect, sql, offset),
    ) as SqlStatement | null;
  },
  formatSql(dialect: Dialect, sql: string): string {
    return NavidogSql.format(dialect, sql);
  },
  completeSql(
    dialect: Dialect,
    sql: string,
    offset: number,
    tables: Record<string, string[]>,
  ): CompletionItem[] {
    return JSON.parse(
      NavidogSql.complete(dialect, sql, offset, JSON.stringify({ tables })),
    ) as CompletionItem[];
  },

  diffTable(before: TableMetadata | null, after: TableDraft): SchemaDiffPlan {
    return JSON.parse(
      NavidogSchema.diffTable(
        before ? JSON.stringify(before) : null,
        JSON.stringify(after),
      ),
    ) as SchemaDiffPlan;
  },
  async applyTableDraft(
    connectionId: string,
    before: TableMetadata | null,
    after: TableDraft,
    database?: string | null,
  ): Promise<SchemaDiffPlan> {
    const raw = await NavidogSchema.applyTableDraft(
      connectionId,
      database ?? null,
      before ? JSON.stringify(before) : null,
      JSON.stringify(after),
    );
    return JSON.parse(raw) as SchemaDiffPlan;
  },
};
