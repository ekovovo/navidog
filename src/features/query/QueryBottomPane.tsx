import { Scroll, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  CopyErrorButton,
  DataGrid,
  ErrorBanner,
  Icon,
  IconButton,
  LoadingOverlay,
  ModalDialog,
  Tabs,
  TextInput,
} from "../../components";
import type {
  Dialect,
  QueryResultSet,
  SqlHistoryEntry,
  SqlSnippet,
} from "../../lib/native";
import { QueryResultEditor } from "./QueryResultEditor";

export interface QueryMessage {
  id: number;
  kind: "info" | "success" | "error";
  text: string;
}

/** Query result set bound to the connection/database context that produced it. */
export interface BoundQueryResult {
  result: QueryResultSet;
  connectionId: string;
  database: string | null;
  schema: string | null;
  dialect: Dialect;
}

export interface QueryBottomPaneProps {
  bottomTab: string;
  bottomTabs: Array<{ id: string; label: string }>;
  onSelectBottomTab: (id: string) => void;
  running: boolean;
  activeResultIndex: number | null;
  results: BoundQueryResult[];
  dialect: Dialect;
  onRefreshResultStatement: (entry: BoundQueryResult, resultIndex: number) => Promise<void>;
  messages: QueryMessage[];
  explainResult: QueryResultSet | null;
  history: SqlHistoryEntry[];
  onClearHistory: () => void;
  snippets: SqlSnippet[];
  onInsertSql: (sql: string) => void;
  onRemoveSnippet: (id: string) => void;
  onOpenNewSnippet: () => void;
  snippetDialogOpen: boolean;
  onCloseSnippetDialog: () => void;
  snippetTitle: string;
  onSnippetTitleChange: (v: string) => void;
  snippetTags: string;
  onSnippetTagsChange: (v: string) => void;
  canSaveSnippet: boolean;
  onSaveSnippet: () => void;
}

/** Bottom results/messages/explain/history/snippets pane and save-snippet modal for QueryWorkbench. */
export function QueryBottomPane(props: QueryBottomPaneProps) {
  return (
    <View class="flex-1 bg-background">
      {/* Bottom result/messages/explain/history/snippets tab bar */}
      <View class="flex-row items-center justify-between border-b border-hairline bg-surface-subtle px-2.5">
        <Tabs
          variant="underline"
          value={props.bottomTab}
          items={props.bottomTabs}
          onChange={props.onSelectBottomTab}
        />
        <If when={props.bottomTab === "history" && props.history.length > 0}>
          <Button
            size="xs"
            variant="ghost"
            label={t("common.clear")}
            onPress={props.onClearHistory}
          />
        </If>
      </View>

      {/* Running overlay */}
      <If when={props.running}>
        <LoadingOverlay label={t("app.running")} />
      </If>

      {/* Result Set Grid (editable when single-table SELECT) */}
      <If when={!props.running && props.activeResultIndex !== null}>
        {() => {
          const idx = props.activeResultIndex!;
          const entry = () => props.results[idx];
          return (
            <If when={Boolean(entry())}>
              <QueryResultEditor
                result={entry()!.result}
                connectionId={entry()!.connectionId}
                database={entry()!.database}
                schema={entry()!.schema}
                dialect={entry()!.dialect}
                onApplied={() => props.onRefreshResultStatement(entry()!, idx)}
              />
            </If>
          );
        }}
      </If>

      {/* Messages tab */}
      <If when={!props.running && props.bottomTab === "messages"}>
        <Scroll class="flex-1 p-3">
          <If when={props.messages.length === 0}>
            <Text class="text-xs text-muted-foreground">{t("app.ready")}</Text>
          </If>
          <View class="gap-1.5">
            <Each of={props.messages} key={(m) => String(m.id)}>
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
                  <If when={m().kind === "error"}>
                    <CopyErrorButton text={m().text} />
                  </If>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </If>

      {/* EXPLAIN tab */}
      <If when={!props.running && props.bottomTab === "explain"}>
        <If when={props.explainResult}>
          {(exp) => (
            <DataGrid
              datasetId={exp().datasetId ?? null}
              rowCount={exp().rowCount}
              columns={exp().columns}
              dialect={props.dialect}
              tableName="explain_plan"
            />
          )}
        </If>
        <If when={!props.explainResult}>
          <View class="flex-1 items-center justify-center p-6">
            <Text class="text-xs text-muted-foreground">
              Run {t("query.explain")} to inspect the query execution plan.
            </Text>
          </View>
        </If>
      </If>

      {/* SQL History tab */}
      <If when={props.bottomTab === "history"}>
        <Scroll class="flex-1 p-2">
          <If when={props.history.length === 0}>
            <View class="items-center justify-center p-6">
              <Text class="text-xs text-muted-foreground">{t("query.no_history")}</Text>
            </View>
          </If>
          <View class="gap-1.5">
            <Each of={props.history} key={(h) => h.id}>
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
                      onPress={() => props.onInsertSql(entry().sql)}
                    />
                  </View>
                  <Text class="font-mono text-xs text-foreground">{entry().sql}</Text>
                  <If when={entry().error}>
                    {(err) => (
                      <ErrorBanner message={err()} variant="inline" mono class="mt-1" />
                    )}
                  </If>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </If>

      {/* Snippets tab */}
      <If when={props.bottomTab === "snippets"}>
        <Scroll class="flex-1 p-2">
          <View class="mb-2 flex-row justify-end">
            <Button
              size="xs"
              variant="outline"
              icon="plus"
              label={t("query.new_snippet")}
              onPress={props.onOpenNewSnippet}
            />
          </View>
          <If when={props.snippets.length === 0}>
            <View class="items-center justify-center p-6">
              <Text class="text-xs text-muted-foreground">{t("common.no_results")}</Text>
            </View>
          </If>
          <View class="gap-1.5">
            <Each of={props.snippets} key={(s: SqlSnippet) => s.id}>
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
                        onPress={() => props.onInsertSql(sn().body)}
                      />
                      <IconButton
                        icon="trash"
                        size="xs"
                        accessibilityLabel={t("common.delete")}
                        onPress={() => props.onRemoveSnippet(sn().id)}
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

      {/* Save Snippet Modal */}
      <ModalDialog
        open={props.snippetDialogOpen}
        onClose={props.onCloseSnippetDialog}
        title={t("query.new_snippet")}
        size="sm"
        footer={
          <View class="flex-row justify-end gap-2">
            <Button variant="ghost" label={t("common.cancel")} onPress={props.onCloseSnippetDialog} />
            <Button
              variant="primary"
              label={t("common.save")}
              disabled={!props.canSaveSnippet}
              onPress={props.onSaveSnippet}
            />
          </View>
        }
      >
        <View class="gap-3">
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">{t("common.name")}</Text>
            <TextInput
              value={props.snippetTitle}
              onChange={props.onSnippetTitleChange}
              placeholder="e.g. Active Users Count"
            />
          </View>
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">Tags (comma separated)</Text>
            <TextInput
              value={props.snippetTags}
              onChange={props.onSnippetTagsChange}
              placeholder="analytics, users"
            />
          </View>
        </View>
      </ModalDialog>
    </View>
  );
}
