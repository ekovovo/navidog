import { Scroll, Text, View, effect, platform, signal } from "nsh";
import { Button as BaseButton, TitleBar } from "nsh/base";
import { Window, isAvailable as desktopAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  Icon,
  ModalDialog,
  Tabs,
  TextInput,
} from "../../components";
import {
  type ConnectionConfig,
  type Dialect,
  nativeApi,
} from "../../lib/native";
import {
  connectToConnection,
  createDefaultConnection,
  getConnectionById,
  groups,
  masterUnlockPrompt,
  saveConnectionConfig,
} from "../../stores/connections";
import { closeConnectionDialog, connectionDialogState } from "../../stores/workspace";
import { ConnectionFormTabs, type ConnectionTab } from "./ConnectionFormTabs";

export { MasterUnlockDialog, PasswordPromptDialog } from "./AuthDialogs";

const DIALECTS: { value: Dialect; label: string; defaultPort: number; defaultUser: string }[] = [
  { value: "postgres", label: "PostgreSQL", defaultPort: 5432, defaultUser: "postgres" },
  { value: "mysql", label: "MySQL", defaultPort: 3306, defaultUser: "root" },
  { value: "mariadb", label: "MariaDB", defaultPort: 3306, defaultUser: "root" },
  { value: "sqlite", label: "SQLite", defaultPort: 0, defaultUser: "" },
];

/**
 * Create / Edit database connection window.
 * Opens as a native secondary `<Window id="connection-editor">` on desktop
 * (falling back to a centered modal dialog off desktop).
 */
export function ConnectionDialog() {
  const draft = signal<ConnectionConfig>(createDefaultConnection("postgres"));
  const dbPassword = signal("");
  const sshSecret = signal("");
  const uriInput = signal("");
  const tab = signal<ConnectionTab>("general");
  const testing = signal(false);
  const saving = signal(false);
  const testResult = signal<{ ok: boolean; message: string } | null>(null);
  const formError = signal<string | null>(null);

  effect(() => {
    const state = connectionDialogState();
    if (!state.open) return;
    testResult.set(null);
    formError.set(null);
    uriInput.set("");
    tab.set("general");
    dbPassword.set("");
    sshSecret.set("");
    if (state.editId) {
      const existing = getConnectionById(state.editId);
      if (existing) {
        draft.set({
          ...existing,
          ssl: { ...existing.ssl },
          ssh: { ...existing.ssh },
          extraParams: { ...(existing.extraParams ?? {}) },
        });
        return;
      }
    }
    draft.set(createDefaultConnection("postgres"));
  });

  const patch = (partial: Partial<ConnectionConfig>) => {
    draft.update((cur) => ({ ...cur, ...partial }));
  };

  const selectDialect = (d: Dialect) => {
    const meta = DIALECTS.find((x) => x.value === d)!;
    draft.update((cur) => ({
      ...cur,
      dialect: d,
      port: meta.defaultPort,
      host: d === "sqlite" ? "" : cur.host || "127.0.0.1",
      username: d === "sqlite" ? "" : cur.username || meta.defaultUser,
      database:
        d === "postgres"
          ? cur.database ?? "postgres"
          : d === "sqlite"
            ? null
            : cur.database === "postgres"
              ? null
              : cur.database,
      sqlitePath: d === "sqlite" ? cur.sqlitePath || ":memory:" : cur.sqlitePath,
    }));
  };

  const handleImportUri = () => {
    const raw = uriInput().trim();
    if (!raw) return;
    try {
      const parsed = nativeApi.parseUri(raw);
      draft.set({ ...parsed.config, id: draft().id });
      if (parsed.password) dbPassword.set(parsed.password);
      formError.set(null);
    } catch (err) {
      formError.set(err instanceof Error ? err.message : String(err));
    }
  };

  const handleTest = async () => {
    testing.set(true);
    testResult.set(null);
    formError.set(null);
    try {
      const res = await nativeApi.testConnection(
        draft(),
        dbPassword() || null,
        sshSecret() || null,
      );
      testResult.set({
        ok: true,
        message: t("connection.test_success", { version: res.version, ms: res.latencyMs }),
      });
    } catch (err) {
      testResult.set({
        ok: false,
        message: t("connection.test_failed", {
          error: err instanceof Error ? err.message : String(err),
        }),
      });
    } finally {
      testing.set(false);
    }
  };

  const handleSave = async () => {
    const cur = { ...draft() };
    if (!cur.name.trim()) {
      cur.name =
        cur.dialect === "sqlite"
          ? cur.sqlitePath || "SQLite"
          : `${cur.dialect}@${cur.host}:${cur.port}`;
    }
    saving.set(true);
    try {
      const isEditing = Boolean(connectionDialogState().editId);
      const saved = saveConnectionConfig(cur, dbPassword() || null, sshSecret() || null);
      closeConnectionDialog();
      if (!isEditing && (saved.dialect === "sqlite" || saved.savePassword)) {
        void connectToConnection(saved.id, dbPassword() || null, sshSecret() || null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes("locked")) {
        masterUnlockPrompt.set({
          error: null,
          onUnlocked: () => {
            void handleSave();
          },
        });
        return;
      }
      formError.set(msg);
    } finally {
      saving.set(false);
    }
  };

  const isSqlite = () => draft().dialect === "sqlite";
  const windowTitle = () =>
    connectionDialogState().editId ? t("connection.title_edit") : t("connection.title_new");

  const FormBody = () => (
    <View class="gap-3.5">
      {/* Dialect segmented selector */}
      <View
        class="flex-row gap-1 border border-border bg-surface-subtle p-1"
        style={{ borderRadius: 9, borderCurve: "continuous" }}
      >
        {DIALECTS.map((d) => {
          const active = () => draft().dialect === d.value;
          return (
            <BaseButton
              onPress={() => selectDialect(d.value)}
              class={`flex-1 items-center justify-center py-1.5 ${
                active()
                  ? "bg-card shadow-xs"
                  : "bg-transparent hover:bg-accent/60"
              }`}
              style={{ borderRadius: 6, borderCurve: "continuous" }}
            >
              <Text
                class={`text-xs ${
                  active() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
                }`}
              >
                {d.label}
              </Text>
            </BaseButton>
          );
        })}
      </View>

      {/* Quick URI import */}
      <View class="flex-row items-center gap-2">
        <TextInput
          value={uriInput()}
          onChange={(v: string) => uriInput.set(v)}
          placeholder={t("connection.uri_placeholder")}
          monospace
          class="flex-1"
        />
        <Button
          variant="outline"
          size="sm"
          label={t("connection.parse_uri")}
          onPress={handleImportUri}
        />
      </View>

      <Tabs
        value={tab()}
        onChange={(v: string) => tab.set(v as ConnectionTab)}
        items={[
          { id: "general", label: t("connection.tab_general") },
          { id: "ssl", label: t("connection.tab_ssl") },
          { id: "ssh", label: t("connection.tab_ssh") },
          { id: "advanced", label: t("connection.tab_advanced") },
        ]}
      />

      <ConnectionFormTabs
        tab={tab()}
        draft={draft()}
        groups={groups()}
        isSqlite={isSqlite()}
        dbPassword={dbPassword()}
        onDbPasswordChange={(v) => dbPassword.set(v)}
        sshSecret={sshSecret()}
        onSshSecretChange={(v) => sshSecret.set(v)}
        patch={patch}
      />

      {/* Test result & form error banners */}
      {testResult() && (
        <View
          class="flex-row items-center gap-2 border border-border bg-card px-3 py-2"
          style={{ borderRadius: 8, borderCurve: "continuous" }}
        >
          <Badge
            label={testResult()!.ok ? "OK" : "ERR"}
            tone={testResult()!.ok ? "success" : "danger"}
          />
          <Text class="flex-1 text-xs text-foreground">{testResult()!.message}</Text>
        </View>
      )}

      {formError() && (
        <View
          class="flex-row items-center gap-2 border border-destructive/40 bg-destructive/10 px-3 py-2"
          style={{ borderRadius: 8, borderCurve: "continuous" }}
        >
          <Icon name="alert-triangle" size={14} tone="destructive" />
          <Text class="flex-1 text-xs text-destructive">{formError()}</Text>
        </View>
      )}
    </View>
  );

  const ActionFooter = () => (
    <View class="flex-1 flex-row items-center justify-between">
      <Button
        variant="outline"
        size="sm"
        busy={testing()}
        label={testing() ? t("connection.testing") : t("connection.test_connection")}
        onPress={() => void handleTest()}
      />
      <View class="flex-row items-center gap-2">
        <Button variant="outline" size="sm" label={t("common.cancel")} onPress={closeConnectionDialog} />
        <Button variant="primary" size="sm" busy={saving()} label={t("common.save")} onPress={() => void handleSave()} />
      </View>
    </View>
  );

  const ConnectionWindowBody = () => {
    const isMac = platform.os === "macos";
    return (
      <View
        testID="connection-dialog"
        class={`flex-1 ${isMac ? "bg-transparent" : "bg-background"}`}
      >
        <View
          macos={
            isMac
              ? { backdrop: { material: "titlebar", blending: "withinWindow", state: "followsWindowActiveState" } }
              : undefined
          }
          class={`shrink-0 border-b border-hairline ${isMac ? "bg-transparent" : "bg-sidebar"}`}
        >
          <TitleBar class="h-[44px] flex-row items-center justify-between pr-3">
            <View class="flex-row items-center gap-2 pl-2">
              <Icon name="database" size={14} tone="primary" />
              <Text class="text-[13px] font-semibold text-foreground">{windowTitle()}</Text>
            </View>
          </TitleBar>
        </View>

        <Scroll class="flex-1 bg-background" contentClass="p-5">
          <FormBody />
        </Scroll>

        <View class="shrink-0 flex-row items-center border-t border-hairline bg-surface-subtle px-5 py-3">
          <ActionFooter />
        </View>
      </View>
    );
  };

  if (desktopAvailable) {
    const isMac = platform.os === "macos";
    return (
      <Window
        id="connection-editor"
        kind="normal"
        parent="main"
        open={connectionDialogState().open}
        onOpenChange={({ open }) => {
          if (!open) closeConnectionDialog();
        }}
        title={windowTitle()}
        defaultSize={{ width: 680, height: 590 }}
        minSize={{ width: 580, height: 500 }}
        defaultPosition="parentCenter"
        titleBar={
          isMac
            ? { style: "hidden", height: 44, controlsOffset: { x: 16, y: 15 } }
            : { style: "default" }
        }
        backdrop={isMac ? "sidebar" : "none"}
        closeOnEscape
      >
        <ConnectionWindowBody />
      </Window>
    );
  }

  return (
    <ModalDialog
      testID="connection-dialog"
      open={connectionDialogState().open}
      onClose={closeConnectionDialog}
      title={windowTitle()}
      size="lg"
      footer={<ActionFooter />}
    >
      <FormBody />
    </ModalDialog>
  );
}
