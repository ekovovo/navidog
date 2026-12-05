import { Clipboard, effect, Scroll, signal, Text, View } from "nsh";
import type { EditorCompletionItem, EditorCompletionKind, EditorRef } from "nsh/base";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  CodeEditor,
  DataGrid,
  Icon,
  IconButton,
  LoadingIndicator,
  LoadingOverlay,
  ModalDialog,
  ResizablePanel,
  ResizablePanelGroup,
  Select,
  Separator,
  Switch,
  Tabs,
  TextInput,
  type TabOption,
} from "../../components";
import { showContextMenu } from "../../lib/contextMenu";
import {
  nativeApi,
  type CompletionItem,
  type Dialect,
  type QueryResultSet,
  type SqlHistoryEntry,
  type SqlSnippet,
} from "../../lib/native";
import { registerGlobalActionHandlers } from "../../lib/shortcuts";
import {
  activeConnectionId,
  activeDatabase,
  activeSchema,
  connectedStatus,
  connections,
  connectToConnection,
  databasesByConn,
  objectsByScope,
  scopeKey,
  snippets,
} from "../../stores/connections";
import { settings } from "../../stores/settings";
import {
  activeTabId,
  statusInfo,
  updateWorkspaceTab,
  type WorkspaceTab,
} from "../../stores/workspace";

interface MessageLine {
  id: number;
  kind: "info" | "success" | "error";
  text: string;
}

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

/**
 * Full SQL Query Workbench with syntax-highlighted Editor, context-aware completion,
 * multi-result DataGrid tabs, EXPLAIN viewer, explicit transactions, SQL history, and snippets.
 */
export function QueryWorkbench(props: { tab: WorkspaceTab }) {
  let editorRef: EditorRef | undefined;
  let cancelToken = 0;
  let nextMsgId = 1;

  const initialConnId =
    props.tab.connectionId || activeConnectionId() || connections()[0]?.id || "";
  const selectedConnId = signal(initialConnId);
  const selectedDatabase = signal(
    props.tab.database ?? activeDatabase() ?? "",
  );
  const sql = signal(props.tab.initialSql ?? "");
  const autoCommit = signal(settings().autoCommit);
  const inTransaction = signal(false);
  const running = signal(false);
  const txBusy = signal(false);

  const results = signal<QueryResultSet[]>([]);
  const explainResult = signal<QueryResultSet | null>(null);
  const messages = signal<MessageLine[]>([]);
  const history = signal<SqlHistoryEntry[]>([]);
  const bottomTab = signal("messages");

  // Save Snippet dialog
  const snippetDialogOpen = signal(false);
  const snippetTitle = signal("");
  const snippetTags = signal("");

  // Plain non-reactive completion cache (only read inside onCompletionRequest;
  // keeping it non-reactive avoids read+write reactive loops inside effects).
  const schemaColumnsCache: Record<string, string[]> = {};
  const describedTables = new Set<string>();

  const currentConn = () => connections().find((c) => c.id === selectedConnId());
  const currentDialect = (): Dialect => currentConn()?.dialect ?? "sqlite";

  const availableDatabases = () => {
    const connId = selectedConnId();
    if (!connId) return [];
    const list = databasesByConn()[connId] ?? [];
    return list.map((d) => ({ value: d.name, label: d.name }));
  };

  const refreshHistory = () => {
    try {
      history.set(nativeApi.listHistory(100));
    } catch {
      // Ignore if store not ready
    }
  };

  // Load history initially
  refreshHistory();

  // Warm schema table & column cache for context-aware SQL completion
  effect(() => {
    const connId = selectedConnId();
    const db = selectedDatabase() || currentConn()?.database || null;
    const schema = props.tab.schema ?? activeSchema() ?? null;
    if (!connId || !connectedStatus()[connId]) return;

    const tableSummaries = objectsByScope()[scopeKey(connId, db, schema, "table")] ?? [];
    const viewSummaries = objectsByScope()[scopeKey(connId, db, schema, "view")] ?? [];
    const allNames = [...tableSummaries, ...viewSummaries].map((o) => o.name);
    if (allNames.length === 0) return;

    for (const name of allNames) {
      if (!schemaColumnsCache[name]) schemaColumnsCache[name] = [];
    }

    // Lazily populate column lists for up to 24 tables in the active scope
    void Promise.all(
      allNames.slice(0, 24).map(async (tbl) => {
        const cacheKey = `${connId}::${db ?? ""}::${schema ?? ""}::${tbl}`;
        if (describedTables.has(cacheKey)) return;
        describedTables.add(cacheKey);
        try {
          const meta = await nativeApi.describeTable(connId, tbl, db, schema);
          schemaColumnsCache[tbl] = meta.columns.map((c) => c.name);
        } catch {
          describedTables.delete(cacheKey);
        }
      }),
    );
  });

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
    if (!connId) return;
    const text = await resolveStatementToRun(runAll);
    if (!text) return;

    const myToken = ++cancelToken;
    running.set(true);
    try {
      const exec = await nativeApi.executeSql(
        connId,
        text,
        selectedDatabase() || currentConn()?.database || null,
      );
      if (myToken !== cancelToken) return;

      results.set(exec.results);
      const nextMsgs: MessageLine[] = [];
      let totalRows = 0;
      exec.results.forEach((res, idx) => {
        if (res.columns.length > 0) {
          totalRows += res.rows.length;
          nextMsgs.push({
            id: nextMsgId++,
            kind: "success",
            text: `[#${idx + 1}] ${t("query.query_returned", {
              count: res.rows.length,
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
      if (myToken === cancelToken) running.set(false);
    }
  };

  const runExplain = async () => {
    const connId = await ensureActiveConnection();
    if (!connId) return;
    const text = await resolveStatementToRun(false);
    if (!text) return;

    const myToken = ++cancelToken;
    running.set(true);
    try {
      const res = await nativeApi.explainSql(
        connId,
        text,
        selectedDatabase() || currentConn()?.database || null,
      );
      if (myToken !== cancelToken) return;
      explainResult.set(res);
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

  // Register global keyboard handlers (Cmd+R / Cmd+Shift+R) when this query tab is active
  effect(() => {
    if (activeTabId() !== props.tab.id) return;
    registerGlobalActionHandlers({
      onRunQuery: () => void runSql(false),
      onRunAll: () => void runSql(true),
    });
  });

  const bottomTabs = (): TabOption[] => {
    const out: TabOption[] = [];
    results().forEach((res, idx) => {
      if (res.columns.length > 0) {
        out.push({
          id: `result-${idx}`,
          label: t("query.tab_results", { index: idx + 1 }),
          badge: String(res.rows.length),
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
      badge: history().length > 0 ? String(history().length) : undefined,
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
      <View class="flex-row flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-subtle px-3 py-1.5">
        <View class="flex-row items-center gap-1.5">
          <Select
            value={selectedConnId()}
            options={connections().map((c) => ({ value: c.id, label: c.name }))}
            placeholder={t("app.no_connection")}
            onChange={(v) => {
              selectedConnId.set(v ?? "");
              const found = connections().find((c) => c.id === v);
              selectedDatabase.set(found?.database ?? "");
            }}
            accessibilityLabel="Query connection"
          />
          <If when={availableDatabases().length > 0}>
            <Select
              value={selectedDatabase()}
              options={availableDatabases()}
              placeholder={t("connection.database")}
              onChange={(v) => selectedDatabase.set(v ?? "")}
              accessibilityLabel="Query database"
            />
          </If>
          <Separator vertical class="mx-1 h-4" />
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
            icon="plus"
            label={t("query.new_snippet")}
            onPress={() => snippetDialogOpen.set(true)}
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
            onChange={({ value }) => {
              sql.set(value);
              updateWorkspaceTab(props.tab.id, { initialSql: value });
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
                  schemaColumnsCache,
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
          {/* Bottom result/messages/explain/history/snippets tab bar */}
          <View class="flex-row items-center justify-between border-b border-border bg-surface-subtle px-2.5">
            <Tabs
              variant="underline"
              value={bottomTab()}
              items={bottomTabs()}
              onChange={(id) => {
                bottomTab.set(id);
                if (id === "history") refreshHistory();
              }}
            />
            <If when={bottomTab() === "history" && history().length > 0}>
              <Button
                size="xs"
                variant="ghost"
                label={t("common.clear")}
                onPress={() => {
                  nativeApi.clearHistory();
                  history.set([]);
                }}
              />
            </If>
          </View>

          {/* Running overlay */}
          <If when={running()}>
            <LoadingOverlay label={t("app.running")} />
          </If>

          {/* Result Set Grid */}
          <If when={!running() && activeResultIndex() !== null}>
            {() => {
              const res = () => results()[activeResultIndex()!];
              return (
                <DataGrid
                  columns={res()?.columns ?? []}
                  rows={res()?.rows ?? []}
                  dialect={currentDialect()}
                  tableName="query_result"
                />
              );
            }}
          </If>

          {/* Messages tab */}
          <If when={!running() && bottomTab() === "messages"}>
            <Scroll class="flex-1 p-3">
              <If when={messages().length === 0}>
                <Text class="text-xs text-muted-foreground">{t("app.ready")}</Text>
              </If>
              <View class="gap-1.5">
                <Each of={messages()} key={(m) => String(m.id)}>
                  {(m) => (
                    <View class="flex-row items-start gap-2 rounded border border-border/60 bg-surface-subtle/60 px-2.5 py-1.5">
                      <Icon
                        name={
                          m().kind === "error"
                            ? "alert-triangle"
                            : m().kind === "success"
                              ? "check-circle"
                              : "info"
                        }
                        size={13}
                        tone={
                          m().kind === "error"
                            ? "destructive"
                            : m().kind === "success"
                              ? "success"
                              : "muted-foreground"
                        }
                      />
                      <Text
                        class={`flex-1 font-mono text-xs ${
                          m().kind === "error" ? "text-destructive" : "text-foreground"
                        }`}
                      >
                        {m().text}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>

          {/* EXPLAIN tab */}
          <If when={!running() && bottomTab() === "explain"}>
            <If when={explainResult()}>
              {(exp) => (
                <DataGrid
                  columns={exp().columns}
                  rows={exp().rows}
                  dialect={currentDialect()}
                  tableName="explain_plan"
                />
              )}
            </If>
            <If when={!explainResult()}>
              <View class="flex-1 items-center justify-center p-6">
                <Text class="text-xs text-muted-foreground">
                  Run {t("query.explain")} to inspect the query execution plan.
                </Text>
              </View>
            </If>
          </If>

          {/* SQL History tab */}
          <If when={bottomTab() === "history"}>
            <Scroll class="flex-1 p-2">
              <If when={history().length === 0}>
                <View class="items-center justify-center p-6">
                  <Text class="text-xs text-muted-foreground">{t("query.no_history")}</Text>
                </View>
              </If>
              <View class="gap-1.5">
                <Each of={history()} key={(h) => h.id}>
                  {(entry) => (
                    <View class="rounded-md border border-border bg-surface-subtle/50 p-2.5">
                      <View class="mb-1 flex-row items-center justify-between">
                        <View class="flex-row items-center gap-2">
                          <Badge label={entry().dialect.toUpperCase()} tone="neutral" />
                          <Text class="text-[11px] font-medium text-foreground">
                            {entry().connectionName}
                          </Text>
                          <Text class="font-mono text-[11px] text-muted-foreground">
                            {entry().elapsedMs} ms
                          </Text>
                          <If when={entry().error}>
                            <Badge label="ERR" tone="danger" />
                          </If>
                        </View>
                        <Button
                          size="xs"
                          variant="ghost"
                          label={t("query.insert_snippet")}
                          onPress={() => insertIntoEditor(entry().sql)}
                        />
                      </View>
                      <Text class="font-mono text-xs text-foreground">{entry().sql}</Text>
                      <If when={entry().error}>
                        {(err) => (
                          <Text class="mt-1 font-mono text-[11px] text-destructive">{err()}</Text>
                        )}
                      </If>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>

          {/* Snippets tab */}
          <If when={bottomTab() === "snippets"}>
            <Scroll class="flex-1 p-2">
              <View class="mb-2 flex-row justify-end">
                <Button
                  size="xs"
                  variant="outline"
                  icon="plus"
                  label={t("query.new_snippet")}
                  onPress={() => snippetDialogOpen.set(true)}
                />
              </View>
              <If when={snippets().length === 0}>
                <View class="items-center justify-center p-6">
                  <Text class="text-xs text-muted-foreground">{t("common.no_results")}</Text>
                </View>
              </If>
              <View class="gap-1.5">
                <Each of={snippets()} key={(s: SqlSnippet) => s.id}>
                  {(sn) => (
                    <View class="rounded-md border border-border bg-surface-subtle/50 p-2.5">
                      <View class="mb-1 flex-row items-center justify-between">
                        <View class="flex-row items-center gap-1.5">
                          <Text class="text-xs font-semibold text-foreground">{sn().title}</Text>
                          <If when={sn().dialect}>
                            {(d) => <Badge label={d().toUpperCase()} tone="primary" />}
                          </If>
                        </View>
                        <View class="flex-row items-center gap-1">
                          <Button
                            size="xs"
                            variant="outline"
                            label={t("query.insert_snippet")}
                            onPress={() => insertIntoEditor(sn().body)}
                          />
                          <IconButton
                            icon="trash"
                            size="xs"
                            accessibilityLabel={t("common.delete")}
                            onPress={() => removeSnippet(sn().id)}
                          />
                        </View>
                      </View>
                      <Text class="font-mono text-xs text-muted-foreground">{sn().body}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </If>
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* Save Snippet Modal */}
      <ModalDialog
        open={snippetDialogOpen()}
        onClose={() => snippetDialogOpen.set(false)}
        title={t("query.new_snippet")}
        size="sm"
        footer={
          <View class="flex-row justify-end gap-2">
            <Button variant="ghost" label={t("common.cancel")} onPress={() => snippetDialogOpen.set(false)} />
            <Button
              variant="primary"
              label={t("common.save")}
              disabled={!snippetTitle().trim() || !sql().trim()}
              onPress={saveCurrentSnippet}
            />
          </View>
        }
      >
        <View class="gap-3">
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">{t("common.name")}</Text>
            <TextInput
              value={snippetTitle()}
              onChange={(v) => snippetTitle.set(v)}
              placeholder="e.g. Active Users Count"
            />
          </View>
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">Tags (comma separated)</Text>
            <TextInput
              value={snippetTags()}
              onChange={(v) => snippetTags.set(v)}
              placeholder="analytics, users"
            />
          </View>
        </View>
      </ModalDialog>
    </View>
  );
}
