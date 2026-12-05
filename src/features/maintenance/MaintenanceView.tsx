import { Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  Icon,
  ModalDialog,
  TextInput,
} from "../../components";
import {
  nativeApi,
  type Dialect,
  type MaintenanceAction,
  type MaintenanceOutput,
} from "../../lib/native";
import { connections, refreshDatabases } from "../../stores/connections";
import type { WorkspaceTab } from "../../stores/workspace";

interface ActionDef {
  action: MaintenanceAction;
  label: string;
  description: string;
}

function actionsForDialect(dialect: Dialect): ActionDef[] {
  if (dialect === "mysql" || dialect === "mariadb") {
    return [
      { action: "analyze", label: t("maintenance.action_analyze"), description: "Update key distribution statistics" },
      { action: "optimize", label: t("maintenance.action_optimize"), description: "Reclaim unused space and defragment" },
      { action: "check", label: t("maintenance.action_check"), description: "Check table and indexes for errors" },
      { action: "repair", label: t("maintenance.action_repair"), description: "Repair corrupted table indexes" },
    ];
  }
  if (dialect === "postgres") {
    return [
      { action: "vacuum", label: t("maintenance.action_vacuum"), description: "Reclaim dead tuple storage" },
      { action: "analyze", label: t("maintenance.action_analyze"), description: "Collect planner statistics" },
      { action: "reindex", label: t("maintenance.action_reindex"), description: "Rebuild all table indexes" },
    ];
  }
  return [
    { action: "analyze", label: t("maintenance.action_analyze"), description: "Update SQLite query planner stats" },
    { action: "vacuum", label: t("maintenance.action_vacuum"), description: "Rebuild database file and reclaim space" },
    { action: "reindex", label: t("maintenance.action_reindex"), description: "Rebuild indexes on this table" },
    { action: "integrityCheck", label: t("maintenance.action_integrity"), description: "Run PRAGMA integrity_check" },
  ];
}

/**
 * Dialect-aware Table Maintenance view with live execution log.
 */
export function MaintenanceView(props: { tab: WorkspaceTab }) {
  const conn = () => connections().find((c) => c.id === props.tab.connectionId);
  const dialect = (): Dialect => conn()?.dialect ?? "sqlite";
  const tableName = () => props.tab.objectName ?? props.tab.title;

  const runningAction = signal<MaintenanceAction | null>(null);
  const outputs = signal<MaintenanceOutput[]>([]);
  const errorMsg = signal<string | null>(null);

  const runAction = async (action: MaintenanceAction) => {
    const c = conn();
    if (!c) return;
    runningAction.set(action);
    errorMsg.set(null);
    try {
      const out = await nativeApi.maintainTable(
        c.id,
        tableName(),
        action,
        props.tab.database ?? c.database ?? null,
        props.tab.schema ?? null,
      );
      outputs.update((list) => [out, ...list]);
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      runningAction.set(null);
    }
  };

  return (
    <View class="flex-1 bg-background" testID="maintenance-view">
      <View class="flex-row items-center justify-between border-b border-border bg-surface-subtle px-4 py-2.5">
        <View class="flex-row items-center gap-2">
          <Icon name="sparkles" size={14} tone="primary" />
          <Text class="text-sm font-semibold text-foreground">
            {t("maintenance.title", { name: tableName() })}
          </Text>
          <Badge label={dialect().toUpperCase()} tone="neutral" />
        </View>
      </View>

      <View class="border-b border-border bg-surface-subtle/40 p-4">
        <View class="flex-row flex-wrap gap-2">
          <Each of={actionsForDialect(dialect())} key={(a) => a.action}>
            {(item) => (
              <View class="w-56 justify-between gap-2 rounded-lg border border-border bg-card p-3">
                <View class="gap-1">
                  <Text class="text-xs font-semibold text-card-foreground">
                    {item().label}
                  </Text>
                  <Text class="text-[11px] text-muted-foreground">{item().description}</Text>
                </View>
                <Button
                  size="xs"
                  variant="outline"
                  icon="play"
                  busy={runningAction() === item().action}
                  disabled={runningAction() !== null}
                  label={t("maintenance.run_selected")}
                  onPress={() => void runAction(item().action)}
                />
              </View>
            )}
          </Each>
        </View>
      </View>

      <If when={errorMsg()}>
        {(err) => (
          <View class="border-b border-destructive/30 bg-destructive/10 px-4 py-2">
            <Text class="font-mono text-xs text-destructive">{err()}</Text>
          </View>
        )}
      </If>

      <View class="flex-1 p-4">
        <Text class="mb-2 text-xs font-semibold text-muted-foreground">
          {t("maintenance.output_title")}
        </Text>
        <Scroll class="flex-1 rounded-md border border-border bg-surface-subtle/50 p-3">
          <If when={outputs().length === 0}>
            <Text class="text-xs text-muted-foreground">{t("app.ready")}</Text>
          </If>
          <View class="gap-3">
            <Each of={outputs()} key={(_, i) => String(i)}>
              {(out) => (
                <View class="gap-1 rounded border border-border bg-background p-2.5">
                  <View class="flex-row items-center justify-between">
                    <View class="flex-row items-center gap-2">
                      <Badge
                        label={out().succeeded ? "OK" : "FAILED"}
                        tone={out().succeeded ? "success" : "danger"}
                      />
                      <Text class="font-mono text-xs font-medium text-foreground">
                        {out().sql}
                      </Text>
                    </View>
                    <Text class="font-mono text-[11px] text-muted-foreground">
                      {out().elapsedMs} ms
                    </Text>
                  </View>
                  <Each of={out().lines} key={(line, i) => `${i}:${line}`}>
                    {(line) => (
                      <Text class="font-mono text-[11px] text-muted-foreground">{line()}</Text>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </View>
        </Scroll>
      </View>
    </View>
  );
}

export interface DbSchemaDialogState {
  open: boolean;
  mode: "database" | "schema";
  connectionId: string;
  database?: string | null;
}

export const dbSchemaDialogState = signal<DbSchemaDialogState>({
  open: false,
  mode: "database",
  connectionId: "",
  database: null,
});

export function openCreateDatabaseDialog(connectionId: string): void {
  dbSchemaDialogState.set({ open: true, mode: "database", connectionId, database: null });
}

export function openCreateSchemaDialog(connectionId: string, database?: string | null): void {
  dbSchemaDialogState.set({ open: true, mode: "schema", connectionId, database: database ?? null });
}

/** Modal dialog for creating a new Database (MySQL/Postgres) or Schema (Postgres). */
export function CreateDbSchemaDialog() {
  const name = signal("");
  const charset = signal("utf8mb4");
  const collation = signal("");
  const owner = signal("");
  const busy = signal(false);
  const errorMsg = signal<string | null>(null);

  const close = () => {
    dbSchemaDialogState.update((s) => ({ ...s, open: false }));
    name.set("");
    collation.set("");
    owner.set("");
    errorMsg.set(null);
  };

  const submit = async () => {
    const st = dbSchemaDialogState();
    const trimmed = name().trim();
    if (!st.connectionId || !trimmed) return;
    busy.set(true);
    errorMsg.set(null);
    try {
      if (st.mode === "database") {
        await nativeApi.createDatabase(
          st.connectionId,
          trimmed,
          charset().trim() || null,
          collation().trim() || null,
        );
      } else {
        await nativeApi.createSchema(
          st.connectionId,
          trimmed,
          st.database ?? null,
          owner().trim() || null,
        );
      }
      await refreshDatabases(st.connectionId);
      close();
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <ModalDialog
      open={dbSchemaDialogState().open}
      onClose={close}
      title={
        dbSchemaDialogState().mode === "database"
          ? t("maintenance.create_db_title")
          : t("maintenance.create_schema_title")
      }
      size="sm"
      footer={
        <View class="flex-row justify-end gap-2">
          <Button variant="ghost" label={t("common.cancel")} onPress={close} />
          <Button
            variant="primary"
            busy={busy()}
            disabled={!name().trim()}
            label={t("common.ok")}
            onPress={() => void submit()}
          />
        </View>
      }
    >
      <View class="gap-3">
        <View class="gap-1">
          <Text class="text-xs font-medium text-foreground">
            {dbSchemaDialogState().mode === "database"
              ? t("maintenance.db_name")
              : t("maintenance.schema_name")}
          </Text>
          <TextInput
            value={name()}
            onChange={(v) => name.set(v)}
            onSubmit={() => void submit()}
            monospace
            placeholder={dbSchemaDialogState().mode === "database" ? "app_db" : "analytics"}
          />
        </View>

        <If when={dbSchemaDialogState().mode === "database"}>
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">{t("maintenance.charset")}</Text>
            <TextInput
              value={charset()}
              onChange={(v) => charset.set(v)}
              monospace
              placeholder="utf8mb4 / UTF8"
            />
          </View>
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">{t("maintenance.collation")}</Text>
            <TextInput
              value={collation()}
              onChange={(v) => collation.set(v)}
              monospace
              placeholder="Optional"
            />
          </View>
        </If>

        <If when={dbSchemaDialogState().mode === "schema"}>
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">{t("maintenance.owner")}</Text>
            <TextInput
              value={owner()}
              onChange={(v) => owner.set(v)}
              monospace
              placeholder="Optional"
            />
          </View>
        </If>

        <If when={errorMsg()}>
          {(err) => <Text class="font-mono text-xs text-destructive">{err()}</Text>}
        </If>
      </View>
    </ModalDialog>
  );
}
