import { Clipboard, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Badge,
  CodeEditor,
  Icon,
  IconButton,
  LoadingIndicator,
  LoadingOverlay,
  Tabs,
  type IconName,
} from "../../components";
import {
  connectedStatus,
  getConnectionById,
  inspectorTarget,
} from "../../stores/connections";

function iconForTarget(kind: string): IconName {
  switch (kind) {
    case "connection":
      return "database";
    case "view":
      return "eye";
    case "function":
      return "code";
    case "trigger":
      return "zap";
    default:
      return "table";
  }
}

export function InspectorPanel() {
  const activeTab = signal<"general" | "ddl" | "fields">("general");
  const copied = signal(false);
  const ddlWrap = signal(true);

  const target = () => inspectorTarget();
  const conn = () => getConnectionById(target()?.connectionId);
  const status = () =>
    target()?.connectionId ? connectedStatus()[target()!.connectionId] : undefined;

  const copyDdl = () => {
    const sql = target()?.ddl;
    if (!sql) return;
    void Clipboard.writeText(sql);
    copied.set(true);
    setTimeout(() => copied.set(false), 1400);
  };

  return (
    <View class="flex-1 bg-transparent">
      <If when={!target()}>
        <View class="flex-1 items-center justify-center gap-2 px-5">
          <Icon name="info" size={20} tone="muted-foreground" />
          <Text class="text-center text-xs text-muted-foreground">
            {t("inspector.empty")}
          </Text>
        </View>
      </If>

      <If when={target()}>
        {(item) => (
          <View class="flex-1">
            {/* Compact segmented switcher at top (Navicat style) */}
            <View class="border-b border-hairline px-2.5 py-1.5">
              <Tabs
                value={activeTab()}
                onChange={(v) => activeTab.set(v as "general" | "ddl" | "fields")}
                items={[
                  { id: "general", label: t("inspector.tab_general") },
                  { id: "fields", label: t("inspector.tab_fields") },
                  { id: "ddl", label: t("inspector.tab_ddl") },
                ]}
              />
            </View>

            {/* Navicat-style prominent object hero header */}
            <View class="flex-row items-center gap-3 border-b border-hairline px-3.5 py-3">
              <View
                class="size-10 shrink-0 items-center justify-center bg-primary/15"
                style={{ borderRadius: 9, borderCurve: "continuous" }}
              >
                <Icon name={iconForTarget(item().kind)} size={18} tone="primary" />
              </View>
              <View class="min-w-0 flex-1 gap-0.5">
                <Text class="truncate text-[13px] font-semibold text-foreground">
                  {item().name}
                </Text>
                <Text class="truncate font-mono text-[11px] text-muted-foreground">
                  {[conn()?.name, item().database, item().schema].filter(Boolean).join(" · ")}
                </Text>
              </View>
              <If when={Boolean(item().loading)}>
                <LoadingIndicator />
              </If>
            </View>

            {/* General tab */}
            <If when={activeTab() === "general"}>
              <If when={Boolean(item().loading) && !item().metadata && item().kind === "table"}>
                <LoadingOverlay label={t("app.loading")} />
              </If>
              <If when={!item().loading || Boolean(item().metadata) || item().kind !== "table"}>
                <Scroll class="flex-1 px-3.5 py-3">
                  <View class="gap-2.5">
                    <MetaRow label={t("inspector.prop_dialect")} value={item().dialect.toUpperCase()} />
                    <If when={status()?.version}>
                      {(ver) => <MetaRow label={t("inspector.prop_version")} value={ver()} mono />}
                    </If>
                    <If when={item().metadata?.engine || item().summary?.engine}>
                      {(eng) => <MetaRow label={t("inspector.prop_engine")} value={eng()} />}
                    </If>
                    <If when={item().summary?.rowCount != null}>
                      <MetaRow
                        label={t("inspector.prop_rows")}
                        value={(item().summary?.rowCount ?? 0).toLocaleString()}
                        mono
                      />
                    </If>
                    <If when={item().metadata?.collation}>
                      {(col) => <MetaRow label={t("inspector.prop_collation")} value={col()} mono />}
                    </If>
                    <If when={item().metadata?.comment || item().summary?.comment}>
                      {(cmt) => <MetaRow label={t("inspector.prop_comment")} value={cmt()} />}
                    </If>
                    <If when={item().metadata}>
                      {(meta) => (
                        <>
                          <MetaRow label={t("designer.tab_columns")} value={String(meta().columns.length)} mono />
                          <MetaRow label={t("designer.tab_indexes")} value={String(meta().indexes.length)} mono />
                          <MetaRow label={t("designer.tab_foreign_keys")} value={String(meta().foreignKeys.length)} mono />
                        </>
                      )}
                    </If>
                  </View>
                </Scroll>
              </If>
            </If>

            {/* DDL tab */}
            <If when={activeTab() === "ddl"}>
              <View class="flex-1">
                <View class="flex-row items-center justify-between border-b border-hairline px-3 py-1">
                  <Text class="text-[11px] text-muted-foreground">{t("inspector.tab_ddl")}</Text>
                  <View class="flex-row items-center gap-0.5">
                    <IconButton
                      icon="wrap-text"
                      size="xs"
                      variant={ddlWrap() ? "secondary" : "ghost"}
                      accessibilityLabel={t("inspector.toggle_wrap")}
                      tooltip={t("inspector.toggle_wrap")}
                      onPress={() => ddlWrap.update((v) => !v)}
                    />
                    <IconButton
                      icon={copied() ? "check" : "copy"}
                      size="xs"
                      accessibilityLabel={t("inspector.copy_ddl")}
                      tooltip={t("inspector.copy_ddl")}
                      onPress={copyDdl}
                    />
                  </View>
                </View>
                <If when={Boolean(item().loading) && !item().ddl}>
                  <LoadingOverlay label={t("app.loading")} />
                </If>
                <If when={item().ddl}>
                  {(sql) => (
                    <CodeEditor
                      value={sql()}
                      language="sql"
                      readOnly
                      lineNumbers={false}
                      softWrap={ddlWrap()}
                      class="flex-1"
                    />
                  )}
                </If>
                <If when={!item().loading && !item().ddl}>
                  <View class="flex-1 items-center justify-center px-4">
                    <Text class="text-xs text-muted-foreground">
                      {t("inspector.no_ddl")}
                    </Text>
                  </View>
                </If>
              </View>
            </If>

            {/* Fields tab */}
            <If when={activeTab() === "fields"}>
              <If when={Boolean(item().loading) && !item().metadata}>
                <LoadingOverlay label={t("app.loading")} />
              </If>
              <If when={!item().loading || Boolean(item().metadata)}>
                <Scroll class="flex-1 px-2.5 py-2">
                  <If when={(item().metadata?.columns.length ?? 0) > 0}>
                    <View class="gap-1.5">
                      <Each of={item().metadata?.columns ?? []} key={(c) => c.name}>
                        {(col) => (
                          <View
                            class="border border-hairline bg-card/80 px-2.5 py-1.5"
                            style={{ borderRadius: 7, borderCurve: "continuous" }}
                          >
                            <View class="flex-row items-center justify-between gap-2">
                              <View class="flex-1 flex-row items-center gap-1.5">
                                <Text class="truncate text-xs font-medium text-foreground">
                                  {col().name}
                                </Text>
                                <If when={col().primaryKey}>
                                  <Badge label="PK" tone="pk" />
                                </If>
                                <If when={!col().nullable}>
                                  <Badge label="NN" tone="neutral" />
                                </If>
                              </View>
                              <Text class="font-mono text-[11px] text-muted-foreground">
                                {col().dataType}
                              </Text>
                            </View>
                            <If when={col().defaultValue || col().comment}>
                              <Text class="mt-0.5 truncate font-mono text-[10.5px] text-muted-foreground">
                                {[
                                  col().defaultValue ? `DEFAULT ${col().defaultValue}` : null,
                                  col().comment,
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </Text>
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                  <If when={(item().metadata?.columns.length ?? 0) === 0}>
                    <View class="items-center justify-center py-8">
                      <Text class="text-xs text-muted-foreground">{t("common.no_results")}</Text>
                    </View>
                  </If>
                </Scroll>
              </If>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

function MetaRow(props: { label: string; value: string; mono?: boolean }) {
  return (
    <View class="gap-0.5">
      <Text class="text-[11px] text-muted-foreground">{props.label}</Text>
      <Text class={`text-xs font-medium text-foreground ${props.mono ? "font-mono" : ""}`}>
        {props.value}
      </Text>
    </View>
  );
}
