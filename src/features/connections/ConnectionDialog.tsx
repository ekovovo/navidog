import { Scroll, Text, View, effect, platform, signal } from "nsh";
import { Button as BaseButton, TitleBar } from "nsh/base";
import { Window, isAvailable as desktopAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  Field,
  Icon,
  ModalDialog,
  Select,
  Switch,
  Tabs,
  TextInput,
} from "../../components";
import {
  type ConnectionConfig,
  type Dialect,
  type SshAuthMethod,
  type SslMode,
  nativeApi,
} from "../../lib/native";
import {
  connectToConnection,
  createDefaultConnection,
  getConnectionById,
  groups,
  masterUnlockPrompt,
  passwordPrompt,
  refreshVaultStatus,
  saveConnectionConfig,
} from "../../stores/connections";
import { closeConnectionDialog, connectionDialogState } from "../../stores/workspace";

const DIALECTS: { value: Dialect; label: string; defaultPort: number; defaultUser: string }[] = [
  { value: "postgres", label: "PostgreSQL", defaultPort: 5432, defaultUser: "postgres" },
  { value: "mysql", label: "MySQL", defaultPort: 3306, defaultUser: "root" },
  { value: "mariadb", label: "MariaDB", defaultPort: 3306, defaultUser: "root" },
  { value: "sqlite", label: "SQLite", defaultPort: 0, defaultUser: "" },
];

const COLOR_DOTS = [
  { id: "", label: "Default", hex: "#8E8E93" },
  { id: "blue", label: "Blue", hex: "#007AFF" },
  { id: "green", label: "Green", hex: "#34C759" },
  { id: "amber", label: "Amber", hex: "#FF9500" },
  { id: "red", label: "Red", hex: "#FF3B30" },
  { id: "purple", label: "Purple", hex: "#AF52DE" },
];

type ConnectionTab = "general" | "ssl" | "ssh" | "advanced";

/** Grouped macOS form card with continuous squircle corners. */
function FormCard(props: { title?: string; children?: unknown }) {
  return (
    <View class="gap-1.5">
      {Boolean(props.title) && (
        <Text class="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {props.title}
        </Text>
      )}
      <View
        class="gap-3 border border-border bg-card p-3.5"
        style={{ borderRadius: 10, borderCurve: "continuous" }}
      >
        {props.children as any}
      </View>
    </View>
  );
}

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
      database: d === "postgres" ? cur.database ?? "postgres" : cur.database,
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

      {/* General tab */}
      {tab() === "general" && (
        <View class="gap-3">
          <FormCard>
            <View class="flex-row gap-3">
              <Field
                label={t("connection.name")}
                value={draft().name}
                onChange={(v: string) => patch({ name: v })}
                placeholder="Production Postgres"
                class="flex-1"
              />
              <View class="w-40 gap-1">
                <Text class="text-xs font-medium text-foreground">{t("connection.group")}</Text>
                <Select
                  accessibilityLabel={t("connection.group")}
                  value={draft().groupId ?? ""}
                  onChange={(v: string | null) => patch({ groupId: v || null })}
                  options={[
                    { value: "", label: t("common.none") },
                    ...groups().map((g) => ({ value: g.id, label: g.name })),
                  ]}
                />
              </View>
            </View>

            {isSqlite() && (
              <Field
                label={t("connection.sqlite_path")}
                value={draft().sqlitePath ?? ""}
                onChange={(v: string) => patch({ sqlitePath: v })}
                placeholder="/path/to/database.db or :memory:"
                monospace
              />
            )}

            {!isSqlite() && (
              <View class="gap-3">
                <View class="flex-row gap-3">
                  <Field
                    label={t("connection.host")}
                    value={draft().host}
                    onChange={(v: string) => patch({ host: v })}
                    placeholder="127.0.0.1"
                    monospace
                    class="flex-1"
                  />
                  <Field
                    label={t("connection.port")}
                    value={String(draft().port)}
                    onChange={(v: string) => patch({ port: Number(v) || 0 })}
                    monospace
                    class="w-28"
                  />
                </View>

                <View class="flex-row gap-3">
                  <Field
                    label={t("connection.username")}
                    value={draft().username}
                    onChange={(v: string) => patch({ username: v })}
                    monospace
                    class="flex-1"
                  />
                  <Field
                    label={t("connection.password")}
                    value={dbPassword()}
                    onChange={(v: string) => dbPassword.set(v)}
                    placeholder="••••••••"
                    masked
                    class="flex-1"
                  />
                </View>

                <View class="flex-row items-end gap-3">
                  <Field
                    label={t("connection.database")}
                    value={draft().database ?? ""}
                    onChange={(v: string) => patch({ database: v || null })}
                    placeholder="Optional default database"
                    monospace
                    class="flex-1"
                  />
                  <View class="pb-1.5">
                    <Switch
                      checked={draft().savePassword}
                      onChange={(v: boolean) => patch({ savePassword: v })}
                      label={t("connection.save_password")}
                    />
                  </View>
                </View>
              </View>
            )}

            {/* Accent color tag */}
            <View class="flex-row items-center justify-between border-t border-hairline pt-2.5">
              <Text class="text-xs text-muted-foreground">{t("connection.color")}</Text>
              <View class="flex-row items-center gap-1.5">
                {COLOR_DOTS.map((dot) => (
                  <Button
                    variant={(draft().color ?? "") === dot.id ? "outline" : "ghost"}
                    size="xs"
                    onPress={() => patch({ color: dot.id || null })}
                    accessibilityLabel={dot.label}
                  >
                    <View class="flex-row items-center gap-1.5">
                      <View
                        class="size-2.5 rounded-full"
                        style={{ backgroundColor: dot.hex }}
                      />
                      <Text class="text-[11px] text-foreground">{dot.label}</Text>
                    </View>
                  </Button>
                ))}
              </View>
            </View>
          </FormCard>
        </View>
      )}

      {/* SSL tab */}
      {tab() === "ssl" && (
        <FormCard>
          <View class="gap-1">
            <Text class="text-xs font-medium text-foreground">{t("connection.ssl_mode")}</Text>
            <Select
              accessibilityLabel={t("connection.ssl_mode")}
              value={draft().ssl.mode}
              onChange={(v: string | null) =>
                patch({
                  ssl: {
                    ...draft().ssl,
                    enabled: (v ?? "disable") !== "disable",
                    mode: (v ?? "disable") as SslMode,
                  },
                })
              }
              options={[
                { value: "disable", label: "Disable" },
                { value: "prefer", label: "Prefer" },
                { value: "require", label: "Require" },
                { value: "verify-ca", label: "Verify CA" },
                { value: "verify-full", label: "Verify Full" },
              ]}
            />
          </View>
          <Field
            label={t("connection.ssl_ca")}
            value={draft().ssl.caCertPath ?? ""}
            onChange={(v: string) => patch({ ssl: { ...draft().ssl, caCertPath: v || null } })}
            placeholder="/path/to/ca.pem"
            monospace
          />
          <Field
            label={t("connection.ssl_cert")}
            value={draft().ssl.clientCertPath ?? ""}
            onChange={(v: string) => patch({ ssl: { ...draft().ssl, clientCertPath: v || null } })}
            placeholder="/path/to/client-cert.pem"
            monospace
          />
        </FormCard>
      )}

      {/* SSH tab */}
      {tab() === "ssh" && (
        <FormCard>
          <Switch
            checked={draft().ssh.enabled}
            onChange={(enabled: boolean) => patch({ ssh: { ...draft().ssh, enabled } })}
            label={t("connection.ssh_enable")}
          />
          {draft().ssh.enabled && (
            <View class="gap-3">
              <View class="flex-row gap-3">
                <Field
                  label={t("connection.ssh_host")}
                  value={draft().ssh.host}
                  onChange={(host: string) => patch({ ssh: { ...draft().ssh, host } })}
                  placeholder="bastion.example.com"
                  monospace
                  class="flex-1"
                />
                <Field
                  label={t("connection.ssh_port")}
                  value={String(draft().ssh.port)}
                  onChange={(v: string) => patch({ ssh: { ...draft().ssh, port: Number(v) || 22 } })}
                  monospace
                  class="w-24"
                />
              </View>
              <View class="flex-row gap-3">
                <Field
                  label={t("connection.ssh_user")}
                  value={draft().ssh.username}
                  onChange={(username: string) => patch({ ssh: { ...draft().ssh, username } })}
                  monospace
                  class="flex-1"
                />
                <View class="w-40 gap-1">
                  <Text class="text-xs font-medium text-foreground">
                    {t("connection.ssh_auth_method")}
                  </Text>
                  <Select
                    accessibilityLabel={t("connection.ssh_auth_method")}
                    value={draft().ssh.authMethod}
                    onChange={(v: string | null) =>
                      patch({
                        ssh: {
                          ...draft().ssh,
                          authMethod: (v ?? "password") as SshAuthMethod,
                        },
                      })
                    }
                    options={[
                      { value: "password", label: t("connection.ssh_auth_password") },
                      { value: "privateKey", label: t("connection.ssh_auth_key") },
                    ]}
                  />
                </View>
              </View>
              {draft().ssh.authMethod === "privateKey" && (
                <Field
                  label={t("connection.ssh_key_path")}
                  value={draft().ssh.privateKeyPath ?? ""}
                  onChange={(v: string) =>
                    patch({ ssh: { ...draft().ssh, privateKeyPath: v || null } })
                  }
                  placeholder="~/.ssh/id_ed25519"
                  monospace
                />
              )}
              <View class="flex-row items-end gap-3">
                <Field
                  label={
                    draft().ssh.authMethod === "privateKey"
                      ? t("connection.ssh_passphrase")
                      : t("connection.ssh_password")
                  }
                  value={sshSecret()}
                  onChange={(v: string) => sshSecret.set(v)}
                  masked
                  class="flex-1"
                />
                <View class="pb-1.5">
                  <Switch
                    checked={draft().ssh.saveSecret}
                    onChange={(saveSecret: boolean) =>
                      patch({ ssh: { ...draft().ssh, saveSecret } })
                    }
                    label={t("connection.save_password")}
                  />
                </View>
              </View>
            </View>
          )}
        </FormCard>
      )}

      {/* Advanced tab */}
      {tab() === "advanced" && (
        <FormCard>
          <View class="flex-row gap-3">
            <Field
              label={t("connection.connect_timeout")}
              value={String(draft().connectTimeoutSecs)}
              onChange={(v: string) => patch({ connectTimeoutSecs: Number(v) || 10 })}
              monospace
              class="flex-1"
            />
            <Field
              label={t("connection.read_timeout")}
              value={String(draft().readTimeoutSecs)}
              onChange={(v: string) => patch({ readTimeoutSecs: Number(v) || 30 })}
              monospace
              class="flex-1"
            />
          </View>
          <Field
            label={t("connection.tab_notes")}
            value={draft().notes ?? ""}
            onChange={(v: string) => patch({ notes: v || null })}
            placeholder={t("connection.notes_placeholder")}
            multiline
          />
        </FormCard>
      )}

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
      <View testID="connection-dialog" class="flex-1 bg-background">
        {/* Draggable macOS title bar auto-reserving traffic-light inset */}
        <TitleBar
          class={`h-[44px] shrink-0 flex-row items-center justify-between border-b border-hairline pr-3 ${
            isMac ? "bg-sidebar/80" : "bg-sidebar"
          }`}
        >
          <View class="flex-row items-center gap-2 pl-2">
            <Icon name="database" size={14} tone="primary" />
            <Text class="text-[13px] font-semibold text-foreground">{windowTitle()}</Text>
          </View>
        </TitleBar>

        <Scroll class="flex-1" contentClass="p-5">
          <FormBody />
        </Scroll>

        <View class="shrink-0 flex-row items-center border-t border-hairline bg-sidebar/70 px-5 py-3">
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

/** Interactive prompt for connections configured with "ask password". */
export function PasswordPromptDialog() {
  const pwd = signal("");
  const ssh = signal("");
  const busy = signal(false);

  const submit = async () => {
    const prompt = passwordPrompt();
    if (!prompt) return;
    busy.set(true);
    const ok = await connectToConnection(
      prompt.connectionId,
      pwd(),
      prompt.needsSshSecret ? ssh() : null,
    );
    busy.set(false);
    if (ok) {
      pwd.set("");
      ssh.set("");
    }
  };

  return (
    <ModalDialog
      open={passwordPrompt() !== null}
      onClose={() => {
        passwordPrompt.set(null);
        pwd.set("");
        ssh.set("");
      }}
      title={t("connection.ask_password_title")}
      description={
        passwordPrompt()
          ? t("connection.ask_password_prompt", { name: passwordPrompt()!.connectionName })
          : undefined
      }
      size="sm"
      footer={
        <View class="flex-row items-center gap-2">
          <Button variant="outline" size="sm" label={t("common.cancel")} onPress={() => passwordPrompt.set(null)} />
          <Button
            variant="primary"
            size="sm"
            busy={busy()}
            label={t("navigator.action_open_conn")}
            onPress={() => void submit()}
          />
        </View>
      }
    >
      <View class="gap-3">
        <Field
          label={t("connection.password")}
          value={pwd()}
          onChange={(v: string) => pwd.set(v)}
          masked
        />
        {Boolean(passwordPrompt()?.needsSshSecret) && (
          <Field
            label={t("connection.ssh_password")}
            value={ssh()}
            onChange={(v: string) => ssh.set(v)}
            masked
          />
        )}
        {passwordPrompt()?.error && (
          <Text class="text-xs text-destructive">{passwordPrompt()!.error}</Text>
        )}
      </View>
    </ModalDialog>
  );
}

/** Single-prompt dialog to unlock the master-password encrypted credential vault once per session. */
export function MasterUnlockDialog() {
  const masterPwd = signal("");
  const busy = signal(false);

  const submit = () => {
    const prompt = masterUnlockPrompt();
    if (!prompt) return;
    busy.set(true);
    try {
      nativeApi.unlockVault(masterPwd());
      refreshVaultStatus();
      const cb = prompt.onUnlocked;
      masterPwd.set("");
      masterUnlockPrompt.set(null);
      cb?.();
    } catch (err) {
      masterUnlockPrompt.update((p) =>
        p ? { ...p, error: err instanceof Error ? err.message : String(err) } : null,
      );
    } finally {
      busy.set(false);
    }
  };

  return (
    <ModalDialog
      open={masterUnlockPrompt() !== null}
      onClose={() => {
        masterUnlockPrompt.set(null);
        masterPwd.set("");
      }}
      title={t("security.unlock_title")}
      description={t("security.unlock_prompt")}
      size="sm"
      footer={
        <View class="flex-row items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            label={t("common.cancel")}
            onPress={() => {
              masterUnlockPrompt.set(null);
              masterPwd.set("");
            }}
          />
          <Button
            variant="primary"
            size="sm"
            busy={busy()}
            label={t("security.unlock_cta")}
            onPress={submit}
          />
        </View>
      }
    >
      <View class="gap-3">
        <Field
          label={t("security.current_password")}
          value={masterPwd()}
          onChange={(v: string) => masterPwd.set(v)}
          masked
        />
        {masterUnlockPrompt()?.error && (
          <Text class="text-xs text-destructive">{masterUnlockPrompt()!.error}</Text>
        )}
      </View>
    </ModalDialog>
  );
}
