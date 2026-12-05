import { Clipboard, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  Icon,
  LoadingIndicator,
  LoadingOverlay,
  ModalDialog,
  SearchInput,
  Switch,
  Tabs,
} from "../../components";
import { showContextMenu } from "../../lib/contextMenu";
import { type ObjectKind, type ObjectSummary, nativeApi } from "../../lib/native";
import {
  activeConnectionId,
  activeDatabase,
  activeSchema,
  getConnectionById,
  inspectObject,
  loadingScopes,
  objectsByScope,
  openDesignerTab,
  openMaintenanceTab,
  openQueryTabForConnection,
  openTableTab,
  refreshAllObjects,
  scopeKey,
} from "../../stores/connections";
import { activeObjectCategory, type WorkspaceTab } from "../../stores/workspace";

export interface ObjectListViewProps {
  tab: WorkspaceTab;
  /** When true, syncs active category with the Navicat top toolbar (`activeObjectCategory`). */
  syncedCategory?: boolean;
}

export function ObjectListView(props: ObjectListViewProps) {
  const localKind = signal<ObjectKind>(props.tab.objectKind ?? "table");
  const filter = signal("");
  const selectedName = signal<string | null>(null);
  const busy = signal(false);
  const errorMsg = signal<string | null>(null);

  const confirmAction = signal<"drop" | "truncate" | "empty" | null>(null);
  const renameOpen = signal(false);
  const renameValue = signal("");
  const duplicateOpen = signal(false);
  const duplicateName = signal("");
  const duplicateWithData = signal(true);

  const kind = (): ObjectKind => (props.syncedCategory ? activeObjectCategory() : localKind());
  const setKind = (next: ObjectKind) => {
    if (props.syncedCategory) {
      activeObjectCategory.set(next);
    } else {
      localKind.set(next);
    }
    selectedName.set(null);
  };

  const connId = () =>
    props.syncedCategory
      ? (activeConnectionId() ?? props.tab.connectionId)
      : props.tab.connectionId;
  const conn = () => getConnectionById(connId());
  const db = () => (props.syncedCategory ? activeDatabase() : (props.tab.database ?? null));
  const schema = () =>
    props.syncedCategory
      ? (activeSchema() ?? activeDatabase())
      : (props.tab.schema ?? props.tab.database ?? null);

  const isScopeLoading = () =>
    busy() ||
    Boolean(
      loadingScopes()[`objs:${connId()}:${db() ?? ""}:${schema() ?? ""}`],
    );

  const items = (): ObjectSummary[] => {
    const raw =
      objectsByScope()[scopeKey(connId(), db(), schema(), kind())] ?? [];
    const q = filter().trim().toLowerCase();
    return q ? raw.filter((o) => o.name.toLowerCase().includes(q)) : raw;
  };

  const selectedObj = () => items().find((i) => i.name === selectedName()) ?? null;

  const refresh = async () => {
    busy.set(true);
    errorMsg.set(null);
    await refreshAllObjects(connId(), db(), schema());
    busy.set(false);
  };

  const handleOpen = (obj: ObjectSummary) => {
    if (obj.kind === "table" || obj.kind === "view") {
      openTableTab(connId(), obj.name, db(), schema());
    } else {
      openDesignerTab(connId(), obj.kind, obj.name, db(), schema());
    }
  };

  const handleConfirmDestructive = async () => {
    const obj = selectedObj();
    const act = confirmAction();
    if (!obj || !act) return;
    confirmAction.set(null);
    busy.set(true);
    errorMsg.set(null);
    try {
      if (act === "drop") {
        await nativeApi.dropObject(connId(), obj.kind, obj.name, db(), schema());
        selectedName.set(null);
      } else if (act === "truncate") {
        await nativeApi.truncateTable(connId(), obj.name, db(), schema());
      } else if (act === "empty") {
        await nativeApi.emptyTable(connId(), obj.name, db(), schema());
      }
      await refreshAllObjects(connId(), db(), schema());
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleRename = async () => {
    const obj = selectedObj();
    const target = renameValue().trim();
    if (!obj || !target || target === obj.name) return;
    renameOpen.set(false);
    busy.set(true);
    errorMsg.set(null);
    try {
      await nativeApi.renameObject(
        connId(),
        obj.kind,
        obj.name,
        target,
        db(),
        schema(),
      );
      selectedName.set(target);
      await refreshAllObjects(connId(), db(), schema());
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const handleDuplicate = async () => {
    const obj = selectedObj();
    const target = duplicateName().trim();
    if (!obj || !target) return;
    duplicateOpen.set(false);
    busy.set(true);
    errorMsg.set(null);
    try {
      await nativeApi.duplicateTable(
        connId(),
        obj.name,
        target,
        duplicateWithData(),
        db(),
        schema(),
      );
      await refreshAllObjects(connId(), db(), schema());
    } catch (err) {
      errorMsg.set(err instanceof Error ? err.message : String(err));
    } finally {
      busy.set(false);
    }
  };

  const openRowContextMenu = (obj: ObjectSummary, pagePos: { x: number; y: number }) => {
    selectedName.set(obj.name);
    const isTable = obj.kind === "table";
    const isTableOrView = obj.kind === "table" || obj.kind === "view";
    const sc = schema();
    showContextMenu(
      [
        isTableOrView
          ? { label: t("navigator.action_open_table"), onSelect: () => handleOpen(obj) }
          : null,
        {
          label: t("navigator.action_design_table"),
          onSelect: () =>
            openDesignerTab(connId(), obj.kind, obj.name, db(), schema()),
        },
        isTableOrView
          ? {
              label: t("menu.new_query"),
              onSelect: () =>
                openQueryTabForConnection(
                  connId(),
                  db(),
                  `SELECT * FROM ${sc ? `"${sc}".` : ""}"${obj.name}" LIMIT 100;`,
                ),
            }
          : null,
        { type: "separator" },
        {
          label: t("ctx.copy_name"),
          onSelect: () => void Clipboard.writeText(obj.name),
        },
        isTableOrView
          ? {
              label: t("ctx.copy_select"),
              onSelect: () =>
                void Clipboard.writeText(`SELECT * FROM ${sc ? `"${sc}".` : ""}"${obj.name}";`),
            }
          : null,
        {
          label: t("ctx.copy_ddl"),
          onSelect: () => {
            void nativeApi
              .objectDdl(connId(), obj.kind, obj.name, db(), schema())
              .then((sql) => Clipboard.writeText(sql));
          },
        },
        { type: "separator" },
        isTable
          ? {
              label: t("common.duplicate"),
              onSelect: () => {
                duplicateName.set(`${obj.name}_copy`);
                duplicateWithData.set(true);
                duplicateOpen.set(true);
              },
            }
          : null,
        {
          label: t("common.rename"),
          onSelect: () => {
            renameValue.set(obj.name);
            renameOpen.set(true);
          },
        },
        isTable
          ? {
              label: t("navigator.action_maintain"),
              onSelect: () => openMaintenanceTab(connId(), obj.name, db(), schema()),
            }
          : null,
        isTable
          ? {
              label: t("navigator.action_truncate_table"),
              destructive: true,
              onSelect: () => confirmAction.set("truncate"),
            }
          : null,
        isTable
          ? {
              label: t("ctx.empty_table"),
              destructive: true,
              onSelect: () => confirmAction.set("empty"),
            }
          : null,
        { type: "separator" },
        {
          label: t("common.delete"),
          destructive: true,
          onSelect: () => confirmAction.set("drop"),
        },
      ],
      pagePos,
    );
  };

  const formatBytes = (bytes: number | null | undefined): string => {
    if (bytes == null) return "—";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const dialect = () => conn()?.dialect ?? "postgres";
  const categoryTabs = () => {
    const base = [
      { id: "table", label: t("navigator.cat_tables") },
      { id: "view", label: t("navigator.cat_views") },
    ];
    if (dialect() !== "sqlite") {
      base.push(
        { id: "function", label: t("navigator.cat_functions") },
        { id: "procedure", label: t("navigator.cat_procedures") },
      );
    }
    base.push({ id: "trigger", label: t("navigator.cat_triggers") });
    if (dialect() === "mysql" || dialect() === "mariadb") {
      base.push({ id: "event", label: t("navigator.cat_events") });
    }
    return base;
  };

  return (
    <View
      class="flex-1 bg-background"
      onContextMenu={(e) => {
        showContextMenu(
          [
            {
              label: t("common.add"),
              onSelect: () =>
                openDesignerTab(connId(), kind(), null, db(), schema()),
            },
            { label: t("common.refresh"), onSelect: () => void refresh() },
          ],
          e.pagePosition,
        );
      }}
    >
      {/* Category tabs (only for standalone object-list tabs; pinned Objects tab uses the top Navicat toolbar) */}
      <If when={!props.syncedCategory}>
        <View class="flex-row items-center justify-between border-b border-hairline bg-surface-subtle px-3 py-1.5">
          <View class="flex-row items-center gap-2">
            <Tabs
              value={kind()}
              onChange={(v) => setKind(v as ObjectKind)}
              items={categoryTabs()}
            />
            <If when={isScopeLoading()}>
              <LoadingIndicator label={t("app.loading")} />
            </If>
          </View>
          <View class="w-56">
            <SearchInput
              value={filter()}
              onChange={(v) => filter.set(v)}
              placeholder={t("common.search")}
            />
          </View>
        </View>
      </If>

      {/* Focused object action toolbar (no duplicate New Query button) */}
      <View class="flex-row items-center justify-between border-b border-hairline bg-surface-subtle/60 px-3 py-1.5">
        <View class="flex-row items-center gap-1.5">
          <Button
            variant="primary"
            size="xs"
            icon="plus"
            label={t("common.add")}
            onPress={() =>
              openDesignerTab(connId(), kind(), null, db(), schema())
            }
          />
          <Button
            variant="outline"
            size="xs"
            icon="table"
            label={t("navigator.action_open_table")}
            disabled={!selectedObj()}
            onPress={() => {
              const obj = selectedObj();
              if (obj) handleOpen(obj);
            }}
          />
          <Button
            variant="outline"
            size="xs"
            icon="edit"
            label={t("navigator.action_design_table")}
            disabled={!selectedObj()}
            onPress={() => {
              const obj = selectedObj();
              if (obj) {
                openDesignerTab(connId(), obj.kind, obj.name, db(), schema());
              }
            }}
          />
          <Button
            variant="ghost"
            size="xs"
            icon="trash"
            label={t("common.delete")}
            disabled={!selectedObj()}
            onPress={() => confirmAction.set("drop")}
          />
          <If when={props.syncedCategory && isScopeLoading()}>
            <LoadingIndicator label={t("app.loading")} class="ml-1" />
          </If>
        </View>

        <View class="flex-row items-center gap-1.5">
          <If when={props.syncedCategory}>
            <View class="w-48">
              <SearchInput
                value={filter()}
                onChange={(v) => filter.set(v)}
                placeholder={t("common.search")}
              />
            </View>
          </If>
          <Button
            variant="ghost"
            size="xs"
            icon="refresh"
            busy={isScopeLoading()}
            label={t("common.refresh")}
            onPress={() => void refresh()}
          />
        </View>
      </View>

      <If when={errorMsg()}>
        {(err) => (
          <View class="border-b border-destructive/30 bg-destructive/10 px-3 py-1.5">
            <Text class="text-xs text-destructive">{err()}</Text>
          </View>
        )}
      </If>

      {/* Column header row */}
      <View class="h-7 flex-row items-center border-b border-hairline bg-surface-subtle px-3">
        <Text class="flex-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t("objects.col_name")}
        </Text>
        <Text class="w-24 text-right text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t("objects.col_rows")}
        </Text>
        <Text class="w-24 text-right text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t("objects.col_size")}
        </Text>
        <Text class="w-28 pl-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t("objects.col_engine")}
        </Text>
        <Text class="w-48 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {t("objects.col_comment")}
        </Text>
      </View>

      {/* Loading overlay when fetching initial objects */}
      <If when={isScopeLoading() && items().length === 0}>
        <LoadingOverlay label={t("app.loading")} />
      </If>

      {/* Object rows */}
      <If when={items().length > 0}>
        <Scroll class="flex-1">
          <Each of={items()} key={(o) => o.name}>
            {(obj) => {
              const isSelected = () => selectedName() === obj().name;
              let lastTapMs = 0;
              return (
                <View
                  class={`h-8 flex-row items-center border-b border-hairline/70 px-3 transition-colors duration-100 hover:bg-accent/50 ${
                    isSelected() ? "bg-primary/12" : "bg-background"
                  }`}
                  onPress={() => {
                    const cur = obj();
                    const now = Date.now();
                    if (selectedName() === cur.name && now - lastTapMs < 380) {
                      handleOpen(cur);
                      lastTapMs = 0;
                      return;
                    }
                    lastTapMs = now;
                    selectedName.set(cur.name);
                    void inspectObject(
                      connId(),
                      db(),
                      schema(),
                      cur.kind,
                      cur.name,
                      cur,
                    );
                  }}
                  onContextMenu={(e) => openRowContextMenu(obj(), e.pagePosition)}
                >
                  <View class="flex-1 flex-row items-center gap-2">
                    <Icon
                      name={obj().kind === "view" ? "eye" : "table"}
                      size={13}
                      tone={isSelected() ? "primary" : "muted-foreground"}
                    />
                    <Text class="text-[12.5px] font-medium text-foreground">
                      {obj().name}
                    </Text>
                  </View>
                  <Text class="w-24 text-right font-mono text-xs text-muted-foreground">
                    {obj().rowCount != null ? obj().rowCount!.toLocaleString() : "—"}
                  </Text>
                  <Text class="w-24 text-right font-mono text-xs text-muted-foreground">
                    {formatBytes(obj().dataLength)}
                  </Text>
                  <View class="w-28 pl-3">
                    <If when={obj().engine}>
                      {(eng) => <Badge label={eng()} tone="neutral" />}
                    </If>
                  </View>
                  <Text class="w-48 truncate text-xs text-muted-foreground">
                    {obj().comment ?? ""}
                  </Text>
                </View>
              );
            }}
          </Each>
        </Scroll>
      </If>

      <If when={!isScopeLoading() && items().length === 0}>
        <EmptyState
          title={t("common.no_results")}
          description={`${conn()?.name ?? ""} · ${schema() ?? db() ?? ""}`}
          showMark
        />
      </If>

      {/* Destructive confirmation */}
      <ConfirmDialog
        open={confirmAction() !== null}
        onClose={() => confirmAction.set(null)}
        onConfirm={() => void handleConfirmDestructive()}
        title={
          confirmAction() === "drop"
            ? t("objects.confirm_drop_title", { kind: kind() })
            : t("objects.confirm_truncate_title")
        }
        body={
          confirmAction() === "drop"
            ? t("objects.confirm_drop_body", {
                kind: kind(),
                name: selectedObj()?.name ?? "",
              })
            : t("objects.confirm_truncate_body", { name: selectedObj()?.name ?? "" })
        }
        confirmLabel={
          confirmAction() === "drop"
            ? t("common.delete")
            : t("navigator.action_truncate_table")
        }
        cancelLabel={t("common.cancel")}
        destructive
        busy={busy()}
      />

      {/* Rename modal */}
      <ModalDialog
        open={renameOpen()}
        onClose={() => renameOpen.set(false)}
        title={t("common.rename")}
        size="sm"
        footer={
          <View class="flex-row items-center gap-2">
            <Button variant="outline" size="sm" label={t("common.cancel")} onPress={() => renameOpen.set(false)} />
            <Button variant="primary" size="sm" busy={busy()} label={t("common.save")} onPress={() => void handleRename()} />
          </View>
        }
      >
        <Field
          label={t("common.name")}
          value={renameValue()}
          onChange={(v) => renameValue.set(v)}
          monospace
        />
      </ModalDialog>

      {/* Duplicate table modal */}
      <ModalDialog
        open={duplicateOpen()}
        onClose={() => duplicateOpen.set(false)}
        title={t("common.duplicate")}
        size="sm"
        footer={
          <View class="flex-row items-center gap-2">
            <Button variant="outline" size="sm" label={t("common.cancel")} onPress={() => duplicateOpen.set(false)} />
            <Button variant="primary" size="sm" busy={busy()} label={t("common.duplicate")} onPress={() => void handleDuplicate()} />
          </View>
        }
      >
        <View class="gap-3">
          <Field
            label={t("designer.table_name_label")}
            value={duplicateName()}
            onChange={(v) => duplicateName.set(v)}
            monospace
          />
          <Switch
            checked={duplicateWithData()}
            onChange={(v) => duplicateWithData.set(v)}
            label={t("navigator.action_duplicate_data")}
          />
        </View>
      </ModalDialog>
    </View>
  );
}
