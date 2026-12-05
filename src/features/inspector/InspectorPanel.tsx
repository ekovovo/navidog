import { Clipboard, Scroll, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Badge, CodeEditor, Icon, IconButton, Tabs } from "../../components";
import {
  connectedStatus,
  getConnectionById,
  inspectorTarget,
} from "../../stores/connections";

export function InspectorPanel() {
  const activeTab = signal<"general" | "ddl" | "fields">("general");
  const copied = signal(false);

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
    <View class="flex-1 bg-sidebar">
      {/* Header */}
      <View class="h-9 flex-row items-center justify-between border-b border-sidebar-border px-3">
        <Text class="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {t("shell.inspector_title")}
        </Text>
        <If when={target()}>
          {(item) => <Badge label={item().kind} tone="neutral" />}
        </If>
      </View>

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
            {/* Object title strip */}
            <View class="border-b border-sidebar-border px-3 py-2">
              <Text class="truncate text-[13px] font-semibold text-foreground">
                {item().name}
              </Text>
              <Text class="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                {[conn()?.name, item().database, item().schema].filter(Boolean).join(" · ")}
              </Text>
            </View>

            <View class="border-b border-sidebar-border px-2 py-1.5">
              <Tabs
                value={activeTab()}
                onChange={(v) => activeTab.set(v as "general" | "ddl" | "fields")}
                items={[
                  { id: "general", label: t("inspector.tab_general") },
                  { id: "ddl", label: t("inspector.tab_ddl") },
                  { id: "fields", label: t("inspector.tab_fields") },
                ]}
              />
            </View>

            {/* General tab */}
            <If when={activeTab() === "general"}>
              <Scroll class="flex-1 px-3 py-2.5">
                <View class="gap-2">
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

            {/* DDL tab */}
            <If when={activeTab() === "ddl"}>
              <View class="flex-1">
                <View class="flex-row items-center justify-between border-b border-sidebar-border px-3 py-1">
                  <Text class="text-[11px] text-muted-foreground">{t("inspector.tab_ddl")}</Text>
                  <IconButton
                    icon={copied() ? "check" : "copy"}
                    size="xs"
                    accessibilityLabel={t("inspector.copy_ddl")}
                    tooltip={t("inspector.copy_ddl")}
                    onPress={copyDdl}
                  />
                </View>
                <If when={item().ddl}>
                  {(sql) => (
                    <CodeEditor
                      value={sql()}
                      language="sql"
                      readOnly
                      lineNumbers={false}
                      class="flex-1"
                    />
                  )}
                </If>
                <If when={!item().ddl}>
                  <View class="flex-1 items-center justify-center px-4">
                    <Text class="text-xs text-muted-foreground">
                      {item().loading ? t("app.loading") : t("inspector.no_ddl")}
                    </Text>
                  </View>
                </If>
              </View>
            </If>

            {/* Fields tab */}
            <If when={activeTab() === "fields"}>
              <Scroll class="flex-1 px-2 py-1.5">
                <If when={(item().metadata?.columns.length ?? 0) > 0}>
                  <View class="gap-1">
                    <Each of={item().metadata?.columns ?? []} key={(c) => c.name}>
                      {(col) => (
                        <View class="rounded-md border border-sidebar-border/60 bg-background/70 px-2.5 py-1.5">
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
                    <Text class="text-xs text-muted-foreground">
                      {t("inspector.empty")}
                    </Text>
                  </View>
                </If>
              </Scroll>
            </If>
          </View>
        )}
      </If>
    </View>
  );
}

function MetaRow(props: { label: string; value: string; mono?: boolean }) {
  return (
    <View class="flex-row items-start justify-between gap-3 border-b border-sidebar-border/40 pb-1.5">
      <Text class="text-[11.5px] text-muted-foreground">{props.label}</Text>
      <Text
        class={`flex-1 text-right text-xs text-foreground ${props.mono ? "font-mono" : ""}`}
      >
        {props.value}
      </Text>
    </View>
  );
}
