import { effect, signal, Text, View } from "nsh";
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
  passwordPrompt,
  saveConnectionConfig,
} from "../../stores/connections";
import { closeConnectionDialog, connectionDialogState } from "../../stores/workspace";

const COLOR_DOTS = [
  { id: "", label: "Default", hex: "#8E8E93" },
  { id: "#007AFF", label: "Blue", hex: "#007AFF" },
  { id: "#34C759", label: "Green", hex: "#34C759" },
  { id: "#FF9F0A", label: "Amber", hex: "#FF9F0A" },
  { id: "#FF453A", label: "Red", hex: "#FF453A" },
  { id: "#AF52DE", label: "Purple", hex: "#AF52DE" },
];

const DIALECTS: { value: Dialect; label: string; port: number }[] = [
  { value: "mysql", label: "MySQL", port: 3306 },
  { value: "mariadb", label: "MariaDB", port: 3306 },
  { value: "postgres", label: "PostgreSQL", port: 5432 },
  { value: "sqlite", label: "SQLite", port: 0 },
];

export function ConnectionDialog() {
  const tab = signal("general");
  const draft = signal<ConnectionConfig>(createDefaultConnection("postgres"));
  const dbPassword = signal("");
  const sshSecret = signal("");
  const uriInput = signal("");
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; message: string } | null>(null);
  const formError = signal<string | null>(null);

  effect(() => {
    const state = connectionDialogState();
    if (!state.open) return;
    const existing = state.editId ? getConnectionById(state.editId) : undefined;
    draft.set(existing ? JSON.parse(JSON.stringify(existing)) : createDefaultConnection("postgres"));
    dbPassword.set("");
    sshSecret.set("");
    uriInput.set("");
    testResult.set(null);
    formError.set(null);
    tab.set("general");
  });

  const patch = (updates: Partial<ConnectionConfig>) =>
    draft.update((d) => ({ ...d, ...updates }));

  const selectDialect = (d: Dialect) => {
    const preset = DIALECTS.find((item) => item.value === d);
    draft.update((cur) => ({
      ...cur,
      dialect: d,
      port: preset?.port ?? cur.port,
      host: d === "sqlite" ? "" : cur.host || "127.0.0.1",
      username:
        d === "sqlite"
          ? ""
          : d === "postgres"
            ? cur.username === "root" || !cur.username
              ? "postgres"
              : cur.username
            : cur.username === "postgres" || !cur.username
              ? "root"
              : cur.username,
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
    try {
      const isEditing = Boolean(connectionDialogState().editId);
      const saved = saveConnectionConfig(cur, dbPassword() || null, sshSecret() || null);
      closeConnectionDialog();
      if (!isEditing && (saved.dialect === "sqlite" || saved.savePassword)) {
        void connectToConnection(saved.id, dbPassword() || null, sshSecret() || null);
      }
    } catch (err) {
      formError.set(err instanceof Error ? err.message : String(err));
    }
  };

  const isSqlite = () => draft().dialect === "sqlite";

  return (
    <ModalDialog
      testID="connection-dialog"
      open={connectionDialogState().open}
      onClose={closeConnectionDialog}
      title={connectionDialogState().editId ? t("connection.title_edit") : t("connection.title_new")}
      size="lg"
      footer={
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
            <Button variant="primary" size="sm" label={t("common.save")} onPress={() => void handleSave()} />
          </View>
        </View>
      }
    >
      <View class="gap-3">
        {/* Dialect selector pills */}
        <View class="flex-row gap-2">
          <Each of={DIALECTS} key={(d) => d.value}>
            {(d) => (
              <Button
                variant={draft().dialect === d().value ? "primary" : "outline"}
                size="sm"
                label={d().label}
                class="flex-1"
                onPress={() => selectDialect(d().value)}
              />
            )}
          </Each>
        </View>

        {/* Quick URI import */}
        <View class="flex-row items-center gap-2">
          <TextInput
            value={uriInput()}
            onChange={(v) => uriInput.set(v)}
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
          onChange={(v) => tab.set(v)}
          items={[
            { id: "general", label: t("connection.tab_general") },
            { id: "ssl", label: t("connection.tab_ssl") },
            { id: "ssh", label: t("connection.tab_ssh") },
            { id: "advanced", label: t("connection.tab_advanced") },
          ]}
        />

        {/* General tab */}
        <If when={tab() === "general"}>
          <View class="gap-3 pt-1">
            <View class="flex-row gap-3">
              <Field
                label={t("connection.name")}
                value={draft().name}
                onChange={(v) => patch({ name: v })}
                placeholder="Production Postgres"
                class="flex-1"
              />
              <View class="w-40 gap-1">
                <Text class="text-xs font-medium text-foreground">{t("connection.group")}</Text>
                <Select
                  accessibilityLabel={t("connection.group")}
                  value={draft().groupId ?? ""}
                  onChange={(v) => patch({ groupId: v || null })}
                  options={[
                    { value: "", label: t("common.none") },
                    ...groups().map((g) => ({ value: g.id, label: g.name })),
                  ]}
                />
              </View>
            </View>

            <If when={isSqlite()}>
              <Field
                label={t("connection.sqlite_path")}
                value={draft().sqlitePath ?? ""}
                onChange={(v) => patch({ sqlitePath: v })}
                placeholder="/path/to/database.db or :memory:"
                monospace
              />
            </If>

            <If when={!isSqlite()}>
              <View class="gap-3">
                <View class="flex-row gap-3">
                  <Field
                    label={t("connection.host")}
                    value={draft().host}
                    onChange={(v) => patch({ host: v })}
                    placeholder="127.0.0.1"
                    monospace
                    class="flex-1"
                  />
                  <Field
                    label={t("connection.port")}
                    value={String(draft().port)}
                    onChange={(v) => patch({ port: Number(v) || 0 })}
                    monospace
                    class="w-28"
                  />
                </View>

                <View class="flex-row gap-3">
                  <Field
                    label={t("connection.username")}
                    value={draft().username}
                    onChange={(v) => patch({ username: v })}
                    monospace
                    class="flex-1"
                  />
                  <Field
                    label={t("connection.password")}
                    value={dbPassword()}
                    onChange={(v) => dbPassword.set(v)}
                    placeholder="••••••••"
                    masked
                    class="flex-1"
                  />
                </View>

                <View class="flex-row items-end gap-3">
                  <Field
                    label={t("connection.database")}
                    value={draft().database ?? ""}
                    onChange={(v) => patch({ database: v || null })}
                    placeholder="Optional default database"
                    monospace
                    class="flex-1"
                  />
                  <View class="pb-1.5">
                    <Switch
                      checked={draft().savePassword}
                      onChange={(v) => patch({ savePassword: v })}
                      label={t("connection.save_password")}
                    />
                  </View>
                </View>
              </View>
            </If>

            {/* Accent color dot picker */}
            <View class="flex-row items-center justify-between pt-1">
              <Text class="text-xs text-muted-foreground">{t("connection.color")}</Text>
              <View class="flex-row items-center gap-1.5">
                <Each of={COLOR_DOTS} key={(d) => d.label}>
                  {(dot) => (
                    <Button
                      variant={(draft().color ?? "") === dot().id ? "outline" : "ghost"}
                      size="xs"
                      onPress={() => patch({ color: dot().id || null })}
                      accessibilityLabel={dot().label}
                    >
                      <View class="flex-row items-center gap-1.5">
                        <View
                          class="size-2.5 rounded-full"
                          style={{ backgroundColor: dot().hex }}
                        />
                        <Text class="text-[11px] text-foreground">{dot().label}</Text>
                      </View>
                    </Button>
                  )}
                </Each>
              </View>
            </View>
          </View>
        </If>

        {/* SSL tab */}
        <If when={tab() === "ssl"}>
          <View class="gap-3 pt-1">
            <View class="gap-1">
              <Text class="text-xs font-medium text-foreground">{t("connection.ssl_mode")}</Text>
              <Select
                accessibilityLabel={t("connection.ssl_mode")}
                value={draft().ssl.mode}
                onChange={(v) =>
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
              onChange={(v) => patch({ ssl: { ...draft().ssl, caCertPath: v || null } })}
              placeholder="/path/to/ca.pem"
              monospace
            />
            <Field
              label={t("connection.ssl_cert")}
              value={draft().ssl.clientCertPath ?? ""}
              onChange={(v) => patch({ ssl: { ...draft().ssl, clientCertPath: v || null } })}
              placeholder="/path/to/client-cert.pem"
              monospace
            />
          </View>
        </If>

        {/* SSH tab */}
        <If when={tab() === "ssh"}>
          <View class="gap-3 pt-1">
            <Switch
              checked={draft().ssh.enabled}
              onChange={(enabled) => patch({ ssh: { ...draft().ssh, enabled } })}
              label={t("connection.ssh_enable")}
            />
            <If when={draft().ssh.enabled}>
              <View class="gap-3">
                <View class="flex-row gap-3">
                  <Field
                    label={t("connection.ssh_host")}
                    value={draft().ssh.host}
                    onChange={(host) => patch({ ssh: { ...draft().ssh, host } })}
                    placeholder="bastion.example.com"
                    monospace
                    class="flex-1"
                  />
                  <Field
                    label={t("connection.ssh_port")}
                    value={String(draft().ssh.port)}
                    onChange={(v) => patch({ ssh: { ...draft().ssh, port: Number(v) || 22 } })}
                    monospace
                    class="w-24"
                  />
                </View>
                <View class="flex-row gap-3">
                  <Field
                    label={t("connection.ssh_user")}
                    value={draft().ssh.username}
                    onChange={(username) => patch({ ssh: { ...draft().ssh, username } })}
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
                      onChange={(v) =>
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
                <If when={draft().ssh.authMethod === "privateKey"}>
                  <Field
                    label={t("connection.ssh_key_path")}
                    value={draft().ssh.privateKeyPath ?? ""}
                    onChange={(v) =>
                      patch({ ssh: { ...draft().ssh, privateKeyPath: v || null } })
                    }
                    placeholder="~/.ssh/id_ed25519"
                    monospace
                  />
                </If>
                <View class="flex-row items-end gap-3">
                  <Field
                    label={
                      draft().ssh.authMethod === "privateKey"
                        ? t("connection.ssh_passphrase")
                        : t("connection.ssh_password")
                    }
                    value={sshSecret()}
                    onChange={(v) => sshSecret.set(v)}
                    masked
                    class="flex-1"
                  />
                  <View class="pb-1.5">
                    <Switch
                      checked={draft().ssh.saveSecret}
                      onChange={(saveSecret) =>
                        patch({ ssh: { ...draft().ssh, saveSecret } })
                      }
                      label={t("connection.save_password")}
                    />
                  </View>
                </View>
              </View>
            </If>
          </View>
        </If>

        {/* Advanced tab */}
        <If when={tab() === "advanced"}>
          <View class="gap-3 pt-1">
            <View class="flex-row gap-3">
              <Field
                label={t("connection.connect_timeout")}
                value={String(draft().connectTimeoutSecs)}
                onChange={(v) => patch({ connectTimeoutSecs: Number(v) || 10 })}
                monospace
                class="flex-1"
              />
              <Field
                label={t("connection.read_timeout")}
                value={String(draft().readTimeoutSecs)}
                onChange={(v) => patch({ readTimeoutSecs: Number(v) || 30 })}
                monospace
                class="flex-1"
              />
            </View>
            <Field
              label={t("connection.tab_notes")}
              value={draft().notes ?? ""}
              onChange={(v) => patch({ notes: v || null })}
              placeholder={t("connection.notes_placeholder")}
              multiline
            />
          </View>
        </If>

        {/* Test result banner */}
        <If when={testResult()}>
          {(res) => (
            <View class="flex-row items-center gap-2 rounded-md border border-border bg-surface-subtle px-3 py-2">
              <Badge label={res().ok ? "OK" : "ERR"} tone={res().ok ? "success" : "danger"} />
              <Text class="flex-1 text-xs text-foreground">{res().message}</Text>
            </View>
          )}
        </If>

        <If when={formError()}>
          {(err) => (
            <View class="flex-row items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2">
              <Icon name="alert-triangle" size={14} tone="destructive" />
              <Text class="flex-1 text-xs text-destructive">{err()}</Text>
            </View>
          )}
        </If>
      </View>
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
          onChange={(v) => pwd.set(v)}
          masked
        />
        <If when={Boolean(passwordPrompt()?.needsSshSecret)}>
          <Field
            label={t("connection.ssh_password")}
            value={ssh()}
            onChange={(v) => ssh.set(v)}
            masked
          />
        </If>
        <If when={passwordPrompt()?.error}>
          {(err) => <Text class="text-xs text-destructive">{err()}</Text>}
        </If>
      </View>
    </ModalDialog>
  );
}
