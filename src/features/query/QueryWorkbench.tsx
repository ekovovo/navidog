import { cleanup, Clipboard, effect, keymap, signal, Text, View } from "nsh";
import type { EditorCompletionItem, EditorCompletionKind, EditorRef } from "nsh/base";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  CodeEditor,
  ErrorBanner,
  Field,
  Icon,
  LoadingIndicator,
  ModalDialog,
  ResizablePanel,
  ResizablePanelGroup,
  Select,
  Separator,
  Switch,
  type TabOption,
} from "../../components";
import { showContextMenu } from "../../lib/contextMenu";
import {
  nativeApi,
  type CompletionItem,
  type Dialect,
  type QueryResultSet,
} from "../../lib/native";
import { registerGlobalActionHandlers, SHORTCUTS } from "../../lib/shortcuts";
import {
  activeConnectionId,
  activeDatabase,
  activeSchema,
  clearCompletionColumnsForPrefix,
  completionTableKey,
  connectedStatus,
  connections,
  connectToConnection,
  databasesByConn,
  formatNewQueryTabTitle,
  getCachedTableColumns,
  objectsByScope,
  refreshSavedQueries,
  refreshSqlHistory,
  scopeKey,
  setCachedTableColumns,
  snippets,
  sqlHistory,
} from "../../stores/connections";
import { settings } from "../../stores/settings";
import {
  activeTabId,
  statusInfo,
  updateWorkspaceTab,
  type WorkspaceTab,
} from "../../stores/workspace";
import { QueryBottomPane, type BoundQueryResult, type QueryMessage } from "./QueryBottomPane";

type MessageLine = QueryMessage;

function mapCompletionKind(kind: CompletionItem["kind"]): EditorCompletionKind {
  switch (kind) {
    case "table":
      return "struct";
    case "column":
      return "field";
    case "function":
      return "function";
    default:
      return "keyword";
  }
}

const SCHEMA_MUTATING_LEAD_KW = new Set([
  "CREATE",
  "ALTER",
  "DROP",
  "RENAME",
  "TRUNCATE",
  "COMMENT",
  "DO",
  "CALL",
  "ROLLBACK",
  "ABORT",
]);

function stripLeadingSqlComments(sql: string): string {
  let s = sql.trimStart();
  while (s.length > 0) {
    if (s.startsWith("--") || s.startsWith("#")) {
      const nl = s.indexOf("\n");
      s = nl === -1 ? "" : s.slice(nl + 1).trimStart();
    } else if (s.startsWith("/*")) {
      let depth = 1;
      let i = 2;
      while (i < s.length && depth > 0) {
        if (s[i] === "/" && s[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (s[i] === "*" && s[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          i++;
        }
      }
      s = depth === 0 ? s.slice(i).trimStart() : "";
    } else {
      break;
    }
  }
  return s;
}

function sqlMayMutateSchema(dialect: Dialect, sql: string): boolean {
  const stmts = nativeApi.splitStatements(dialect, sql);
  for (const stmt of stmts) {
    const rest = stripLeadingSqlComments(stmt.text);
    const match = /^[A-Za-z_]+/.exec(rest);
    if (match && SCHEMA_MUTATING_LEAD_KW.has(match[0].toUpperCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Full SQL Query Workbench with syntax-highlighted Editor, context-aware completion,
 * multi-result DataGrid tabs, EXPLAIN viewer, explicit transactions, SQL history, and snippets.
 */
export function QueryWorkbench(props: { tab: WorkspaceTab }) {
  let editorRef: EditorRef | undefined;
  let cancelToken = 0;
  let closed = false;
  let nextMsgId = 1;

  const initialConnId =
    props.tab.connectionId || activeConnectionId() || connections()[0]?.id || "";
  const initialConn = connections().find((c) => c.id === initialConnId);
  const selectedConnId = signal(initialConnId);
  const selectedDatabase = signal(
    props.tab.database ??
      (initialConnId === activeConnectionId() ? activeDatabase() : null) ??
      initialConn?.database ??
      (initialConn?.dialect === "sqlite" ? "main" : ""),
  );
  const selectedSchema = signal(
    initialConn?.dialect === "postgres"
      ? (props.tab.schema ?? (initialConnId === activeConnectionId() ? activeSchema() : null) ?? "")
      : "",
  );
  const sql = signal(props.tab.initialSql ?? "");
  const autoCommit = signal(settings().autoCommit);
  const inTransaction = signal(false);
  const running = signal(false);
  const txBusy = signal(false);

  const results = signal<BoundQueryResult[]>([]);
  const explainResult = signal<QueryResultSet | null>(null);
  const messages = signal<MessageLine[]>([]);
  const bottomTab = signal("messages");

  // Debounce persisting full draft SQL into `tabsById` so typing never triggers
  // per-keystroke full-workspace JSON serialization or sibling tab re-renders.
  let sqlPersistTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPersistedSql = props.tab.initialSql ?? "";
  const flushDraftSqlPersist = () => {
    if (sqlPersistTimer) {
      clearTimeout(sqlPersistTimer);
      sqlPersistTimer = null;
    }
    const cur = sql();
    if (cur !== lastPersistedSql) {
      lastPersistedSql = cur;
      updateWorkspaceTab(props.tab.id, { initialSql: cur });
    }
  };
  const scheduleDraftSqlPersist = () => {
    if (sqlPersistTimer) clearTimeout(sqlPersistTimer);
    sqlPersistTimer = setTimeout(() => {
      sqlPersistTimer = null;
      flushDraftSqlPersist();
    }, 800);
  };

  const disposeRawResultSets = (list: QueryResultSet[]) => {
    for (const r of list) {
      if (r.datasetId != null) nativeApi.disposeDataset(r.datasetId);
    }
  };

  const disposeBoundResults = (list: BoundQueryResult[]) => {
    for (const item of list) {
      if (item.result.datasetId != null) nativeApi.disposeDataset(item.result.datasetId);
    }
  };

  cleanup(() => {
    closed = true;
    cancelToken++;
    flushDraftSqlPersist();
    disposeBoundResults(results());
    const exp = explainResult();
    if (exp?.datasetId != null) nativeApi.disposeDataset(exp.datasetId);
  });

  // Saved `.sql` file tracking (aligned with GPUI `QueryStore`)
  const savedName = signal<string | null>(props.tab.savedQueryName ?? null);
  const lastSavedSql = signal<string>(props.tab.savedQueryName ? (props.tab.initialSql ?? "") : "");
  const saveDialogOpen = signal(false);
  const saveDialogName = signal("");
  const saveDialogError = signal<string | null>(null);

  // Save Snippet dialog
  const snippetDialogOpen = signal(false);
  const snippetTitle = signal("");
  const snippetTags = signal("");

  // Track in-flight describe calls for this workbench without reactive churn.
  const inflightTables = new Set<string>();
  const completionRefreshNonce = signal(0);

  const currentConn = () => connections().find((c) => c.id === selectedConnId());
  const currentDialect = (): Dialect => currentConn()?.dialect ?? "sqlite";
  const effectiveQuerySchema = (): string | null => {
    if (currentDialect() !== "postgres") return null;
    const sc = selectedSchema().trim();
    if (sc) return sc;
    return selectedConnId() === activeConnectionId() ? activeSchema() : null;
  };

  const availableDatabases = () => {
    const connId = selectedConnId();
    if (!connId) return [];
    const list = databasesByConn()[connId] ?? [];
    return list.map((d) => ({ value: d.name, label: d.name }));
  };

  const refreshHistory = () => {
    refreshSqlHistory(100);
  };

  // Load shared history once if not yet populated
  if (sqlHistory().length === 0) {
    refreshHistory();
  }

  // Warm shared bounded table-column cache only while this query tab is active
  effect(() => {
    void completionRefreshNonce();
    if (activeTabId() !== props.tab.id) return;
    const connId = selectedConnId();
    const db = selectedDatabase() || currentConn()?.database || null;
    const schema = currentDialect() === "postgres" ? effectiveQuerySchema() : db;
    if (!connId || !connectedStatus()[connId]) return;

    const tableSummaries = objectsByScope()[scopeKey(connId, db, schema, "table")] ?? [];
    const viewSummaries = objectsByScope()[scopeKey(connId, db, schema, "view")] ?? [];
    const allNames = [...tableSummaries, ...viewSummaries].map((o) => o.name);
    if (allNames.length === 0) return;

    // Lazily populate column lists for up to 24 uncached tables in the active scope
    void Promise.all(
      allNames.slice(0, 24).map(async (tbl) => {
        const cacheKey = completionTableKey(connId, db, schema, tbl);
        if (getCachedTableColumns(cacheKey) || inflightTables.has(cacheKey)) return;
        inflightTables.add(cacheKey);
        try {
          const meta = await nativeApi.describeTable(connId, tbl, db, schema);
          setCachedTableColumns(
            cacheKey,
            meta.columns.map((c) => c.name),
          );
        } catch {
          // Ignore transient describe errors
        } finally {
          inflightTables.delete(cacheKey);
        }
      }),
    );
  });

  const buildCompletionCatalog = (): Record<string, string[]> => {
    const connId = selectedConnId();
    const db = selectedDatabase() || currentConn()?.database || null;
    const schema = currentDialect() === "postgres" ? effectiveQuerySchema() : db;
    if (!connId) return {};
    const tableSummaries = objectsByScope()[scopeKey(connId, db, schema, "table")] ?? [];
    const viewSummaries = objectsByScope()[scopeKey(connId, db, schema, "view")] ?? [];
    const tables: Record<string, string[]> = {};
    for (const o of tableSummaries) {
      tables[o.name] = getCachedTableColumns(completionTableKey(connId, db, schema, o.name)) ?? [];
    }
    for (const o of viewSummaries) {
      tables[o.name] = getCachedTableColumns(completionTableKey(connId, db, schema, o.name)) ?? [];
    }
    return tables;
  };

  const pushMessage = (kind: MessageLine["kind"], text: string) => {
    messages.update((list) => [...list, { id: nextMsgId++, kind, text }]);
  };

  const ensureActiveConnection = async (): Promise<string | null> => {
    const connId = selectedConnId();
    if (!connId) {
      pushMessage("error", t("app.no_connection"));
      bottomTab.set("messages");
      return null;
    }
    if (!connectedStatus()[connId]) {
      const ok = await connectToConnection(connId);
      if (!ok) return null;
    }
    return connId;
  };

  const resolveStatementToRun = async (runAll: boolean): Promise<string> => {
    const full = sql();
    if (runAll) return full.trim();

    if (editorRef) {
      const selected = (await editorRef.selectedText()).trim();
      if (selected.length > 0) return selected;

      const sels = await editorRef.selections();
      const primary = sels[sels.length - 1];
      if (primary) {
        const offset = await editorRef.positionToOffset(primary.head);
        const stmt = nativeApi.statementAtOffset(currentDialect(), full, offset);
        if (stmt && stmt.text.trim().length > 0) return stmt.text.trim();
      }
    }
    return full.trim();
  };

  const runSql = async (runAll: boolean) => {
    const connId = await ensureActiveConnection();
    if (!connId || closed) return;
    const text = await resolveStatementToRun(runAll);
    if (!text || closed) return;

    const runDb = selectedDatabase() || currentConn()?.database || null;
    const runDialect = currentDialect();
    const runSchema = runDialect === "postgres" ? effectiveQuerySchema() : null;

    const mayMutateSchema = sqlMayMutateSchema(runDialect, text);
    const myToken = ++cancelToken;
    running.set(true);
    try {
      const exec = await nativeApi.executeSql(connId, text, runDb);
      if (closed || myToken !== cancelToken) {
        disposeRawResultSets(exec.results);
        return;
      }

      const prevResults = results();
      results.set(
        exec.results.map((result) => ({
          result,
          connectionId: connId,
          database: runDb,
          schema: runSchema,
          dialect: runDialect,
        })),
      );
      disposeBoundResults(prevResults);
      const nextMsgs: MessageLine[] = [];
      let totalRows = 0;
      exec.results.forEach((res, idx) => {
        if (res.columns.length > 0) {
          totalRows += res.rowCount;
          nextMsgs.push({
            id: nextMsgId++,
            kind: "success",
            text: `[#${idx + 1}] ${t("query.query_returned", {
              count: res.rowCount,
              ms: res.elapsedMs,
            })}`,
          });
        } else {
          nextMsgs.push({
            id: nextMsgId++,
            kind: "success",
            text: `[#${idx + 1}] ${t("query.affected_rows", {
              count: res.affectedRows,
              ms: res.elapsedMs,
            })}`,
          });
        }
      });
      messages.set(nextMsgs);
      const firstGridIdx = exec.results.findIndex((r) => r.columns.length > 0);
      bottomTab.set(firstGridIdx >= 0 ? `result-${firstGridIdx}` : "messages");
      statusInfo.update((prev) => ({
        ...prev,
        rowCount: totalRows,
        elapsedMs: exec.totalElapsedMs,
        message: `${exec.results.length} statement(s) OK`,
      }));
      refreshHistory();
    } catch (err) {
      if (myToken !== cancelToken) return;
      const msg = err instanceof Error ? err.message : String(err);
      messages.update((list) => [...list, { id: nextMsgId++, kind: "error", text: msg }]);
      bottomTab.set("messages");
      refreshHistory();
    } finally {
      if (mayMutateSchema) {
        clearCompletionColumnsForPrefix(`${connId}::`);
        if (!closed) completionRefreshNonce.update((n) => n + 1);
      }
      if (myToken === cancelToken) running.set(false);
    }
  };

  const runExplain = async () => {
    const connId = await ensureActiveConnection();
    if (!connId || closed) return;
    const text = await resolveStatementToRun(false);
    if (!text || closed) return;

    const myToken = ++cancelToken;
    running.set(true);
    try {
      const res = await nativeApi.explainSql(
        connId,
        text,
        selectedDatabase() || currentConn()?.database || null,
      );
      if (closed || myToken !== cancelToken) {
        if (res.datasetId != null) nativeApi.disposeDataset(res.datasetId);
        return;
      }
      const prevExplain = explainResult();
      explainResult.set(res);
      if (prevExplain?.datasetId != null) nativeApi.disposeDataset(prevExplain.datasetId);
      bottomTab.set("explain");
      pushMessage("info", `EXPLAIN completed in ${res.elapsedMs} ms`);
    } catch (err) {
      if (myToken !== cancelToken) return;
      pushMessage("error", err instanceof Error ? err.message : String(err));
      bottomTab.set("messages");
    } finally {
      if (myToken === cancelToken) running.set(false);
    }
  };

  const cancelRunning = () => {
    cancelToken++;
    running.set(false);
    pushMessage("info", t("query.query_cancelled"));
  };

  const formatCurrentSql = () => {
    const formatted = nativeApi.formatSql(currentDialect(), sql());
    sql.set(formatted);
    editorRef?.setValue(formatted);
    scheduleDraftSqlPersist();
  };

  const handleTx = async (action: "begin" | "commit" | "rollback") => {
    const connId = await ensureActiveConnection();
    if (!connId) return;
    txBusy.set(true);
    try {
      if (action === "begin") {
        await nativeApi.beginTx(connId);
        inTransaction.set(true);
        pushMessage("info", "BEGIN TRANSACTION");
      } else if (action === "commit") {
        await nativeApi.commitTx(connId);
        inTransaction.set(false);
        pushMessage("success", "COMMIT");
      } else {
        await nativeApi.rollbackTx(connId);
        inTransaction.set(false);
        pushMessage("info", "ROLLBACK");
      }
    } catch (err) {
      pushMessage("error", err instanceof Error ? err.message : String(err));
      bottomTab.set("messages");
    } finally {
      txBusy.set(false);
    }
  };

  const saveQueryWithName = (nameInput: string) => {
    const trimmed = nameInput.trim();
    if (!trimmed) {
      saveDialogError.set(t("query.save_name_placeholder"));
      return;
    }
    const connId = selectedConnId() || "_local";
    const db = selectedDatabase() || currentConn()?.database || "default";
    const sc = effectiveQuerySchema();
    const schemaArg = sc && sc !== db ? sc : null;
    try {
      const content = sql();
      const saved = nativeApi.saveSavedQuery(connId, db, trimmed, content, schemaArg);
      savedName.set(saved.name);
      lastSavedSql.set(content);
      lastPersistedSql = content;
      if (sqlPersistTimer) {
        clearTimeout(sqlPersistTimer);
        sqlPersistTimer = null;
      }
      updateWorkspaceTab(props.tab.id, {
        title: saved.name,
        savedQueryName: saved.name,
        connectionId: selectedConnId(),
        database: db,
        schema: schemaArg ?? undefined,
        initialSql: content,
        dirty: false,
      });
      refreshSavedQueries(connId, db, schemaArg);
      saveDialogOpen.set(false);
      saveDialogError.set(null);
      const okMsg = t("query.saved_ok", { name: saved.name });
      statusInfo.update((prev) => ({ ...prev, message: okMsg }));
      pushMessage("success", okMsg);
    } catch (err) {
      saveDialogError.set(err instanceof Error ? err.message : String(err));
    }
  };

  const triggerSave = (forcePrompt = false) => {
    const existing = savedName();
    if (existing && !forcePrompt) {
      saveQueryWithName(existing);
      return;
    }
    saveDialogName.set(existing ?? "");
    saveDialogError.set(null);
    saveDialogOpen.set(true);
  };

  const saveCurrentSnippet = () => {
    const title = snippetTitle().trim();
    const body = sql().trim();
    if (!title || !body) return;
    const saved = nativeApi.saveSnippet({
      id: "",
      title,
      dialect: currentDialect(),
      tags: snippetTags()
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      body,
    });
    snippets.update((list) => [...list.filter((s) => s.id !== saved.id), saved]);
    snippetTitle.set("");
    snippetTags.set("");
    snippetDialogOpen.set(false);
    bottomTab.set("snippets");
  };

  const removeSnippet = (id: string) => {
    nativeApi.deleteSnippet(id);
    snippets.update((list) => list.filter((s) => s.id !== id));
  };

  const insertIntoEditor = (text: string) => {
    if (editorRef) {
      editorRef.insert(text);
      void editorRef.value().then((v) => sql.set(v));
    } else {
      sql.update((prev) => (prev ? `${prev}\n${text}` : text));
    }
  };

  // Register global keyboard handlers (Cmd+R / Cmd+Shift+R / Cmd+S) when this query tab is active
  effect(() => {
    if (activeTabId() !== props.tab.id) return;
    registerGlobalActionHandlers({
      onRunQuery: () => void runSql(false),
      onRunAll: () => void runSql(true),
      onSaveOrApply: () => triggerSave(false),
    });
  });

  // The code editor binds Command+Enter to insert-line-below. Take that key only while this editor is focused.
  const editorFocused = signal(false);
  effect(() => {
    if (activeTabId() !== props.tab.id || !editorFocused()) return;
    return keymap.bind(
      SHORTCUTS.runQueryAlt,
      () => {
        void runSql(false);
      },
      { when: "always", overFocused: true },
    );
  });

  const bottomTabs = (): TabOption[] => {
    const out: TabOption[] = [];
    results().forEach((entry, idx) => {
      if (entry.result.columns.length > 0) {
        out.push({
          id: `result-${idx}`,
          label: t("query.tab_results", { index: idx + 1 }),
          badge: String(entry.result.rowCount),
        });
      }
    });
    out.push({
      id: "messages",
      label: t("query.tab_messages"),
      badge: messages().length > 0 ? String(messages().length) : undefined,
    });
    out.push({ id: "explain", label: t("query.tab_explain") });
    out.push({
      id: "history",
      label: t("query.tab_history"),
      badge: sqlHistory().length > 0 ? String(sqlHistory().length) : undefined,
    });
    out.push({
      id: "snippets",
      label: t("query.tab_snippets"),
      badge: snippets().length > 0 ? String(snippets().length) : undefined,
    });
    return out;
  };

  const activeResultIndex = (): number | null => {
    const id = bottomTab();
    if (!id.startsWith("result-")) return null;
    const idx = Number(id.slice("result-".length));
    return Number.isInteger(idx) && idx >= 0 && idx < results().length ? idx : null;
  };

  return (
    <View class="flex-1 bg-background" testID="query-workbench">
      {/* Query toolbar */}
      <View class="flex-row items-center justify-between gap-2 border-b border-hairline bg-surface-subtle px-2.5 py-1.5">
        <View class="flex-1 flex-row items-center gap-1 overflow-hidden">
          <Select
            value={selectedConnId()}
            options={connections().map((c) => ({ value: c.id, label: c.name }))}
            placeholder={t("app.no_connection")}
            class="max-w-[155px]"
            onChange={(v) => {
              const nextCid = v ?? "";
              selectedConnId.set(nextCid);
              const found = connections().find((c) => c.id === nextCid);
              const nextDb =
                found?.database ??
                (found?.dialect === "sqlite"
                  ? "main"
                  : (databasesByConn()[nextCid]?.[0]?.name ?? ""));
              const nextSchema =
                found?.dialect === "postgres"
                  ? (nextCid === activeConnectionId() ? (activeSchema() ?? "public") : "public")
                  : "";
              selectedDatabase.set(nextDb);
              selectedSchema.set(nextSchema);
              if (!savedName()) {
                updateWorkspaceTab(props.tab.id, {
                  title: formatNewQueryTabTitle(found?.name, nextDb || null),
                  connectionId: nextCid,
                  database: nextDb || undefined,
                  schema: nextSchema || undefined,
                });
              }
            }}
            accessibilityLabel="Query connection"
          />
          <If when={availableDatabases().length > 0}>
            <Select
              value={selectedDatabase()}
              options={availableDatabases()}
              placeholder={t("connection.database")}
              class="max-w-[125px]"
              onChange={(v) => {
                const nextDb = v ?? "";
                selectedDatabase.set(nextDb);
                if (currentDialect() !== "postgres") {
                  selectedSchema.set("");
                }
                if (!savedName()) {
                  updateWorkspaceTab(props.tab.id, {
                    title: formatNewQueryTabTitle(currentConn()?.name, nextDb || null),
                    database: nextDb || undefined,
                    schema: currentDialect() === "postgres" ? (selectedSchema() || undefined) : undefined,
                  });
                }
              }}
              accessibilityLabel="Query database"
            />
          </If>
          <Separator vertical class="mx-0.5 h-4" />
          <If when={!running()}>
            <Button
              size="xs"
              variant="primary"
              icon="play"
              label={t("query.run")}
              onPress={() => void runSql(false)}
            />
            <Button
              size="xs"
              variant="outline"
              label={t("query.run_all")}
              onPress={() => void runSql(true)}
            />
          </If>
          <If when={running()}>
            <View class="flex-row items-center gap-2">
              <Button
                size="xs"
                variant="danger"
                icon="square"
                label={t("query.cancel")}
                onPress={cancelRunning}
              />
              <LoadingIndicator label={t("app.running")} />
            </View>
          </If>
          <Button
            size="xs"
            variant="ghost"
            icon="zap"
            disabled={running()}
            label={t("query.explain")}
            onPress={() => void runExplain()}
          />
          <Button
            size="xs"
            variant="ghost"
            icon="sparkles"
            label={t("query.format")}
            onPress={formatCurrentSql}
          />
          <Button
            size="xs"
            variant="ghost"
            icon="save"
            label={t("common.save")}
            tooltip={t("query.save_query")}
            onPress={() => triggerSave(false)}
          />
          <Button
            size="xs"
            variant="ghost"
            label={t("query.save_as")}
            onPress={() => triggerSave(true)}
          />
        </View>

        {/* Explicit transaction controls */}
        <View class="flex-row items-center gap-2">
          <Switch
            checked={autoCommit()}
            onChange={(checked) => {
              autoCommit.set(checked);
              if (!checked && !inTransaction()) {
                void handleTx("begin");
              }
            }}
            label={autoCommit() ? t("query.tx_autocommit") : t("query.tx_manual")}
          />
          <If when={!autoCommit()}>
            <View class="flex-row items-center gap-1">
              <If when={!inTransaction()}>
                <Button size="xs" variant="outline" busy={txBusy()} label={t("query.tx_begin")} onPress={() => void handleTx("begin")} />
              </If>
              <If when={inTransaction()}>
                <Badge label="TX OPEN" tone="warning" />
                <Button size="xs" variant="primary" busy={txBusy()} label={t("query.tx_commit")} onPress={() => void handleTx("commit")} />
                <Button size="xs" variant="danger" busy={txBusy()} label={t("query.tx_rollback")} onPress={() => void handleTx("rollback")} />
              </If>
            </View>
          </If>
        </View>
      </View>

      {/* Split Editor + Results */}
      <ResizablePanelGroup
        axis="vertical"
        class="flex-1"
        handleClass="bg-border group-hover:bg-primary/60 group-active:bg-primary"
      >
        <ResizablePanel size={280} minSize={120} class="flex-1">
          <CodeEditor
            ref={(r) => {
              editorRef = r;
            }}
            value={sql()}
            language="sql"
            fontSize={settings().editorFontSize || 12}
            placeholder="SELECT * FROM ..."
            completion
            completionTriggerCharacters={["."]}
            onFocus={() => editorFocused.set(true)}
            onBlur={() => {
              editorFocused.set(false);
              flushDraftSqlPersist();
            }}
            onChange={({ value }) => {
              sql.set(value);
              const isDirty = savedName()
                ? value !== lastSavedSql()
                : value.trim().length > 0;
              updateWorkspaceTab(props.tab.id, { dirty: isDirty });
              scheduleDraftSqlPersist();
            }}
            onContextMenu={(ev) => {
              showContextMenu(
                [
                  {
                    label: t("query.run"),
                    shortcut: "mod+r",
                    disabled: running(),
                    onSelect: () => void runSql(false),
                  },
                  {
                    label: t("query.run_all"),
                    shortcut: "mod+shift+r",
                    disabled: running(),
                    onSelect: () => void runSql(true),
                  },
                  {
                    label: t("query.explain"),
                    disabled: running(),
                    onSelect: () => void runExplain(),
                  },
                  { type: "separator" },
                  {
                    label: t("query.format"),
                    onSelect: formatCurrentSql,
                  },
                  {
                    label: t("query.new_snippet"),
                    onSelect: () => snippetDialogOpen.set(true),
                  },
                  { type: "separator" },
                  {
                    label: t("common.copy"),
                    onSelect: () => {
                      if (editorRef) {
                        void editorRef.selectedText().then((sel) => {
                          void Clipboard.writeText(sel || sql());
                        });
                      } else {
                        void Clipboard.writeText(sql());
                      }
                    },
                  },
                  {
                    label: t("common.paste"),
                    onSelect: () => {
                      void Clipboard.readText().then((txt) => {
                        if (txt) insertIntoEditor(txt);
                      });
                    },
                  },
                ],
                { x: ev.x, y: ev.y },
              );
            }}
            onCompletionRequest={(req) => {
              if (!editorRef) return;
              try {
                const rawItems = nativeApi.completeSql(
                  currentDialect(),
                  sql(),
                  req.offset,
                  buildCompletionCatalog(),
                );
                const mapped: EditorCompletionItem[] = rawItems.map((item) => ({
                  label: item.label,
                  insertText: item.insertText,
                  kind: mapCompletionKind(item.kind),
                  detail: item.detail ?? null,
                }));
                editorRef.presentCompletions(req.id, mapped, false);
              } catch {
                editorRef.presentCompletions(req.id, [], false);
              }
            }}
          />
        </ResizablePanel>

        <ResizablePanel minSize={140} class="flex-1 bg-background">
          <QueryBottomPane
            bottomTab={bottomTab()}
            bottomTabs={bottomTabs()}
            onSelectBottomTab={(id) => {
              bottomTab.set(id);
              if (id === "history") refreshHistory();
            }}
            running={running()}
            activeResultIndex={activeResultIndex()}
            results={results()}
            dialect={currentDialect()}
            onRefreshResultStatement={async (entry, idx) => {
              const origDatasetId = entry.result.datasetId;
              if (!entry.connectionId || closed) return;
              const exec = await nativeApi.executeSql(
                entry.connectionId,
                entry.result.statement,
                entry.database,
              );
              const refreshed = exec.results[0];
              const currentSlot = results()[idx];
              if (
                closed ||
                !refreshed ||
                !currentSlot ||
                currentSlot.result.datasetId !== origDatasetId
              ) {
                disposeRawResultSets(exec.results);
                return;
              }
              const nextEntry: BoundQueryResult = {
                result: refreshed,
                connectionId: entry.connectionId,
                database: entry.database,
                schema: entry.schema,
                dialect: entry.dialect,
              };
              results.update((list) => list.map((item, i) => (i === idx ? nextEntry : item)));
              if (origDatasetId != null) nativeApi.disposeDataset(origDatasetId);
              disposeRawResultSets(exec.results.slice(1));
            }}
            messages={messages()}
            explainResult={explainResult()}
            history={sqlHistory()}
            onClearHistory={() => {
              nativeApi.clearHistory();
              sqlHistory.set([]);
            }}
            snippets={snippets()}
            onInsertSql={insertIntoEditor}
            onRemoveSnippet={removeSnippet}
            onOpenNewSnippet={() => snippetDialogOpen.set(true)}
            snippetDialogOpen={snippetDialogOpen()}
            onCloseSnippetDialog={() => snippetDialogOpen.set(false)}
            snippetTitle={snippetTitle()}
            onSnippetTitleChange={(v) => snippetTitle.set(v)}
            snippetTags={snippetTags()}
            onSnippetTagsChange={(v) => snippetTags.set(v)}
            canSaveSnippet={Boolean(snippetTitle().trim() && sql().trim())}
            onSaveSnippet={saveCurrentSnippet}
          />
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* Save local `.sql` query dialog */}
      <ModalDialog
        open={saveDialogOpen()}
        onClose={() => saveDialogOpen.set(false)}
        title={t("query.save_query")}
        size="sm"
        footer={
          <View class="flex-row items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              label={t("common.cancel")}
              onPress={() => saveDialogOpen.set(false)}
            />
            <Button
              size="sm"
              variant="primary"
              label={t("common.save")}
              disabled={!saveDialogName().trim()}
              onPress={() => saveQueryWithName(saveDialogName())}
            />
          </View>
        }
      >
        <View class="gap-2">
          <Field
            label={t("query.save_name_label")}
            value={saveDialogName()}
            placeholder={t("query.save_name_placeholder")}
            onChange={(v) => {
              saveDialogName.set(v);
              saveDialogError.set(null);
            }}
          />
          <If when={saveDialogError()}>
            {(err) => <ErrorBanner message={err()} variant="inline" />}
          </If>
        </View>
      </ModalDialog>
    </View>
  );
}
