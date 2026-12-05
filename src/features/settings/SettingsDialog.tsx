import { Scroll, Text, View, computed, effect, platform, signal } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Window, currentWindow, isAvailable as desktopAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import {
  Badge,
  Button,
  Field,
  Icon,
  IconButton,
  ModalDialog,
  Select,
  Switch,
  type IconName,
} from "../../components";
import {
  ACCENT_PRESETS,
  type AccentPreset,
  type AppearanceMode,
} from "../../theme/accents";
import {
  settings,
  updateSettings,
  type LanguageMode,
  type UpdateChannel,
} from "../../stores/settings";
import { settingsInitialTab, settingsOpen } from "../../stores/workspace";
import {
  applyUpdateOnQuit,
  applyUpdateRestart,
  downloadAvailableUpdate,
  getAppVersionLabel,
  runUpdateCheck,
  updateStatus,
} from "../../stores/updater";
import { refreshVaultStatus, vaultStatus } from "../../stores/connections";
import { nativeApi } from "../../lib/native";

type SettingsTab = "general" | "editor" | "security" | "updates" | "about";

interface SidebarNavItem {
  id: SettingsTab;
  label: () => string;
  icon: IconName;
  tileBg: string;
}

const NAV_ITEMS: SidebarNavItem[] = [
  { id: "general", label: () => t("settings.tab_general"), icon: "settings", tileBg: "#007AFF" },
  { id: "editor", label: () => t("settings.tab_editor"), icon: "code", tileBg: "#5856D6" },
  { id: "security", label: () => t("settings.tab_security"), icon: "shield", tileBg: "#34C759" },
  { id: "updates", label: () => t("settings.tab_updates"), icon: "download", tileBg: "#FF9500" },
  { id: "about", label: () => t("settings.tab_about"), icon: "info", tileBg: "#8E8E93" },
];

/** macOS System Settings grouped section with continuous squircle corners (noop-inspired). */
function SettingsGroup(props: {
  title?: string;
  footnote?: string;
  children?: unknown;
}) {
  return (
    <View class="gap-1.5">
      {Boolean(props.title) && (
        <Text class="px-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          {props.title}
        </Text>
      )}
      <View
        class="overflow-hidden border border-border bg-card"
        style={{ borderRadius: 10, borderCurve: "continuous" }}
      >
        {props.children as any}
      </View>
      {Boolean(props.footnote) && (
        <Text class="px-1 text-[11px] leading-4 text-muted-foreground">{props.footnote}</Text>
      )}
    </View>
  );
}

/** Single row inside a SettingsGroup with optional top hairline divider. */
function SettingsItem(props: {
  label: string;
  description?: string;
  first?: boolean;
  children?: unknown;
}) {
  return (
    <View
      class={`flex-row items-center justify-between gap-4 px-3.5 py-2.5 ${
        props.first ? "" : "border-t border-hairline"
      }`}
    >
      <View class="min-w-0 flex-1 gap-0.5">
        <Text class="text-[13px] font-medium text-foreground">{props.label}</Text>
        {Boolean(props.description) && (
          <Text class="text-[11px] text-muted-foreground">{props.description}</Text>
        )}
      </View>
      <View class="shrink-0">{props.children as any}</View>
    </View>
  );
}

/**
 * macOS System Settings style Preferences window.
 * Opens in a native secondary `<Window id="settings">` on desktop (falling back
 * to a centered modal dialog on non-desktop environments).
 */
export function SettingsDialog() {
  const tab = signal<SettingsTab>("general");
  const currentMasterPwd = signal("");
  const newMasterPwd = signal("");
  const confirmMasterPwd = signal("");
  const securityError = signal<string | null>(null);
  const securityNotice = signal<string | null>(null);
  const securityBusy = signal(false);

  effect(() => {
    if (settingsOpen()) {
      tab.set(settingsInitialTab());
      refreshVaultStatus();
      securityError.set(null);
      securityNotice.set(null);
      currentMasterPwd.set("");
      newMasterPwd.set("");
      confirmMasterPwd.set("");
    }
  });

  const handleSetOrChangeMaster = () => {
    securityError.set(null);
    securityNotice.set(null);
    const next = newMasterPwd();
    if (!next || next !== confirmMasterPwd()) {
      securityError.set(t("security.password_mismatch"));
      return;
    }
    securityBusy.set(true);
    try {
      const status = vaultStatus();
      nativeApi.setMasterPassword(next, status.mode === "master" ? currentMasterPwd() : null);
      refreshVaultStatus();
      currentMasterPwd.set("");
      newMasterPwd.set("");
      confirmMasterPwd.set("");
      securityNotice.set(t("security.updated_notice"));
    } catch (err) {
      securityError.set(err instanceof Error ? err.message : String(err));
    } finally {
      securityBusy.set(false);
    }
  };

  const handleRemoveMaster = () => {
    securityError.set(null);
    securityNotice.set(null);
    securityBusy.set(true);
    try {
      nativeApi.clearMasterPassword(currentMasterPwd());
      refreshVaultStatus();
      currentMasterPwd.set("");
      newMasterPwd.set("");
      confirmMasterPwd.set("");
      securityNotice.set(t("security.updated_notice"));
    } catch (err) {
      securityError.set(err instanceof Error ? err.message : String(err));
    } finally {
      securityBusy.set(false);
    }
  };

  const handleUnlockInSettings = () => {
    securityError.set(null);
    securityNotice.set(null);
    securityBusy.set(true);
    try {
      nativeApi.unlockVault(currentMasterPwd());
      refreshVaultStatus();
      currentMasterPwd.set("");
      securityNotice.set(t("security.status_unlocked"));
    } catch (err) {
      securityError.set(err instanceof Error ? err.message : String(err));
    } finally {
      securityBusy.set(false);
    }
  };

  const handleLockVault = () => {
    nativeApi.lockVault();
    refreshVaultStatus();
    securityNotice.set(t("security.status_locked"));
  };

  const SettingsContent = () => {
    const win = currentWindow();
    const isMac = platform.os === "macos";
    const leftTrafficLightInset = computed(() => {
      const tb = win?.titleBar();
      return Math.max(tb?.left ?? 0, isMac ? 76 : 12);
    });

    const activeLabel = () => {
      const item = NAV_ITEMS.find((n) => n.id === tab());
      return item ? item.label() : t("settings.title");
    };

    const versionInfo = getAppVersionLabel();
    const upd = () => updateStatus();
    const isCheckingOrDownloading = () => {
      const k = upd().kind;
      return k === "checking" || k === "downloading";
    };

    return (
      <View testID="settings-dialog" class="flex-1 flex-row bg-background">
        {/* Left translucent macOS System Settings sidebar */}
        <View
          class={`w-48 shrink-0 border-r border-hairline ${
            isMac && desktopAvailable ? "bg-sidebar/80" : "bg-sidebar"
          }`}
        >
          {/* Draggable top zone reserving traffic lights */}
          <View
            desktop={{ windowDrag: true }}
            class="h-11 flex-row items-center px-3"
            style={{ paddingLeft: leftTrafficLightInset() }}
          />
          <View class="gap-0.5 px-2.5 pb-3">
            {NAV_ITEMS.map((item) => {
              const selected = () => tab() === item.id;
              return (
                <BaseButton
                  onPress={() => tab.set(item.id)}
                  class={`flex-row items-center gap-2.5 px-2.5 py-1.5 ${
                    selected()
                      ? "bg-primary/14"
                      : "hover:bg-accent active:bg-accent"
                  }`}
                  style={{ borderRadius: 7, borderCurve: "continuous" }}
                >
                  <View
                    class="size-5 items-center justify-center"
                    style={{
                      backgroundColor: item.tileBg,
                      borderRadius: 5,
                      borderCurve: "continuous",
                    }}
                  >
                    <Icon name={item.icon} size={12} color="#FFFFFF" strokeWidth={2} />
                  </View>
                  <Text
                    class={`text-[13px] ${
                      selected() ? "font-semibold text-primary" : "font-medium text-foreground"
                    }`}
                  >
                    {item.label()}
                  </Text>
                </BaseButton>
              );
            })}
          </View>
        </View>

        {/* Right pane: draggable titlebar + grouped settings cards */}
        <View class="min-w-0 flex-1 bg-background">
          <View
            desktop={{ windowDrag: true }}
            class="h-11 shrink-0 flex-row items-center justify-between border-b border-hairline px-5"
          >
            <Text class="text-[14px] font-semibold text-foreground">{activeLabel()}</Text>
            {!desktopAvailable && (
              <IconButton
                icon="x"
                size="xs"
                accessibilityLabel={t("common.close")}
                onPress={() => settingsOpen.set(false)}
              />
            )}
          </View>

          <Scroll class="flex-1" contentClass="gap-5 p-5">
            {/* General tab */}
            {tab() === "general" && (
              <View class="gap-5">
                <SettingsGroup title={t("settings.appearance")}>
                  <SettingsItem label={t("settings.appearance")} first>
                    <View class="flex-row gap-1.5">
                      {(
                        [
                          { id: "system", label: t("settings.appearance_system"), icon: "monitor" },
                          { id: "light", label: t("settings.appearance_light"), icon: "sun" },
                          { id: "dark", label: t("settings.appearance_dark"), icon: "moon" },
                        ] as { id: AppearanceMode; label: string; icon: IconName }[]
                      ).map((opt) => (
                        <Button
                          variant={settings().appearance === opt.id ? "primary" : "outline"}
                          size="xs"
                          icon={opt.icon}
                          label={opt.label}
                          onPress={() => updateSettings({ appearance: opt.id })}
                        />
                      ))}
                    </View>
                  </SettingsItem>

                  <SettingsItem label={t("settings.accent_color")}>
                    <View class="flex-row items-center gap-1.5">
                      {(
                        [
                          { key: "blue", label: t("settings.accent_blue") },
                          { key: "indigo", label: t("settings.accent_indigo") },
                          { key: "graphite", label: t("settings.accent_graphite") },
                          { key: "emerald", label: t("settings.accent_emerald") },
                        ] as { key: AccentPreset; label: string }[]
                      ).map((preset) => {
                        const active = () => settings().accent === preset.key;
                        return (
                          <BaseButton
                            accessibilityLabel={preset.label}
                            onPress={() => updateSettings({ accent: preset.key })}
                            class={`flex-row items-center gap-1.5 border px-2 py-1 ${
                              active()
                                ? "border-primary bg-primary/10"
                                : "border-border bg-card hover:bg-accent"
                            }`}
                            style={{ borderRadius: 6, borderCurve: "continuous" }}
                          >
                            <View
                              class="size-3 rounded-full"
                              style={{ backgroundColor: ACCENT_PRESETS[preset.key].swatch }}
                            />
                            <Text class="text-[11px] font-medium text-foreground">
                              {preset.label}
                            </Text>
                          </BaseButton>
                        );
                      })}
                    </View>
                  </SettingsItem>
                </SettingsGroup>

                <SettingsGroup title={t("settings.language")}>
                  <SettingsItem label={t("settings.language")} first>
                    <View class="w-44">
                      <Select
                        accessibilityLabel={t("settings.language")}
                        value={settings().language}
                        onChange={(v: string | null) =>
                          updateSettings({ language: (v ?? "system") as LanguageMode })
                        }
                        options={[
                          { value: "system", label: t("settings.language_system") },
                          { value: "en", label: t("settings.language_en") },
                          { value: "zh-CN", label: t("settings.language_zh") },
                        ]}
                      />
                    </View>
                  </SettingsItem>
                </SettingsGroup>
              </View>
            )}

            {/* Editor & Grid tab */}
            {tab() === "editor" && (
              <View class="gap-5">
                <SettingsGroup title={t("settings.tab_editor")}>
                  <SettingsItem label={t("settings.page_size")} first>
                    <View class="w-32">
                      <Select
                        accessibilityLabel={t("settings.page_size")}
                        value={String(settings().pageSize)}
                        onChange={(v: string | null) => updateSettings({ pageSize: Number(v) || 100 })}
                        options={[
                          { value: "50", label: "50" },
                          { value: "100", label: "100" },
                          { value: "200", label: "200" },
                          { value: "500", label: "500" },
                          { value: "1000", label: "1000" },
                        ]}
                      />
                    </View>
                  </SettingsItem>

                  <SettingsItem label={t("settings.editor_font_size")}>
                    <View class="w-32">
                      <Select
                        accessibilityLabel={t("settings.editor_font_size")}
                        value={String(settings().editorFontSize)}
                        onChange={(v: string | null) =>
                          updateSettings({ editorFontSize: Number(v) || 13 })
                        }
                        options={[
                          { value: "12", label: "12 px" },
                          { value: "13", label: "13 px" },
                          { value: "14", label: "14 px" },
                          { value: "15", label: "15 px" },
                          { value: "16", label: "16 px" },
                        ]}
                      />
                    </View>
                  </SettingsItem>

                  <SettingsItem label={t("settings.grid_font_size")}>
                    <View class="w-32">
                      <Select
                        accessibilityLabel={t("settings.grid_font_size")}
                        value={String(settings().gridFontSize)}
                        onChange={(v: string | null) =>
                          updateSettings({ gridFontSize: Number(v) || 12 })
                        }
                        options={[
                          { value: "11", label: "11 px" },
                          { value: "12", label: "12 px" },
                          { value: "13", label: "13 px" },
                          { value: "14", label: "14 px" },
                        ]}
                      />
                    </View>
                  </SettingsItem>

                  <SettingsItem label={t("settings.auto_commit")}>
                    <Switch
                      checked={settings().autoCommit}
                      onChange={(autoCommit: boolean) => updateSettings({ autoCommit })}
                    />
                  </SettingsItem>
                </SettingsGroup>
              </View>
            )}

            {/* Security / Single Master Key & Master Password tab */}
            {tab() === "security" && (
              <View class="gap-5">
                <SettingsGroup
                  title={t("security.title")}
                  footnote={t("security.subtitle")}
                >
                  <SettingsItem
                    label={t("security.mode_label")}
                    description={t("security.stored_secrets", {
                      count: vaultStatus().secretCount,
                    })}
                    first
                  >
                    <View class="flex-row items-center gap-2">
                      <Badge
                        label={
                          vaultStatus().mode === "master"
                            ? t("security.mode_master")
                            : t("security.mode_machine")
                        }
                        tone="primary"
                      />
                      <Badge
                        label={
                          vaultStatus().locked
                            ? t("security.status_locked")
                            : t("security.status_unlocked")
                        }
                        tone={vaultStatus().locked ? "warning" : "success"}
                      />
                    </View>
                  </SettingsItem>

                  {vaultStatus().mode === "master" && !vaultStatus().locked && (
                    <SettingsItem label={t("security.lock_cta")}>
                      <Button
                        variant="outline"
                        size="xs"
                        icon="lock"
                        label={t("security.lock_cta")}
                        onPress={handleLockVault}
                      />
                    </SettingsItem>
                  )}
                </SettingsGroup>

                {/* Unlock form when locked */}
                {vaultStatus().mode === "master" && vaultStatus().locked && (
                  <SettingsGroup title={t("security.unlock_title")}>
                    <View class="gap-3 p-3.5">
                      <Field
                        label={t("security.current_password")}
                        value={currentMasterPwd()}
                        onChange={(v: string) => currentMasterPwd.set(v)}
                        masked
                      />
                      <View class="flex-row justify-end">
                        <Button
                          variant="primary"
                          size="sm"
                          busy={securityBusy()}
                          label={t("security.unlock_cta")}
                          onPress={handleUnlockInSettings}
                        />
                      </View>
                    </View>
                  </SettingsGroup>
                )}

                {/* Set / Change / Remove Master Password */}
                {!vaultStatus().locked && (
                  <SettingsGroup
                    title={
                      vaultStatus().mode === "master"
                        ? t("security.change_master")
                        : t("security.set_master")
                    }
                  >
                    <View class="gap-3 p-3.5">
                      {vaultStatus().mode === "master" && (
                        <Field
                          label={t("security.current_password")}
                          value={currentMasterPwd()}
                          onChange={(v: string) => currentMasterPwd.set(v)}
                          masked
                        />
                      )}
                      <Field
                        label={t("security.new_password")}
                        value={newMasterPwd()}
                        onChange={(v: string) => newMasterPwd.set(v)}
                        masked
                      />
                      <Field
                        label={t("security.confirm_password")}
                        value={confirmMasterPwd()}
                        onChange={(v: string) => confirmMasterPwd.set(v)}
                        masked
                      />
                      <View class="flex-row items-center justify-between pt-1">
                        {vaultStatus().mode === "master" && (
                          <Button
                            variant="danger"
                            size="sm"
                            busy={securityBusy()}
                            label={t("security.remove_master")}
                            onPress={handleRemoveMaster}
                          />
                        )}
                        <View class="flex-1" />
                        <Button
                          variant="primary"
                          size="sm"
                          busy={securityBusy()}
                          label={
                            vaultStatus().mode === "master"
                              ? t("security.change_master")
                              : t("security.set_master")
                          }
                          onPress={handleSetOrChangeMaster}
                        />
                      </View>
                    </View>
                  </SettingsGroup>
                )}

                {securityError() && (
                  <View
                    class="flex-row items-center gap-2 border border-destructive/40 bg-destructive/10 px-3 py-2"
                    style={{ borderRadius: 8, borderCurve: "continuous" }}
                  >
                    <Icon name="alert-triangle" size={14} tone="destructive" />
                    <Text class="flex-1 text-xs text-destructive">{securityError()}</Text>
                  </View>
                )}

                {securityNotice() && (
                  <View
                    class="flex-row items-center gap-2 border border-border bg-card px-3 py-2"
                    style={{ borderRadius: 8, borderCurve: "continuous" }}
                  >
                    <Icon name="check" size={14} tone="success" />
                    <Text class="flex-1 text-xs text-foreground">{securityNotice()}</Text>
                  </View>
                )}
              </View>
            )}

            {/* Updates tab */}
            {tab() === "updates" && (
              <View class="gap-5">
                <SettingsGroup title={t("settings.tab_updates")}>
                  <SettingsItem label={t("settings.update_channel")} first>
                    <View class="w-48">
                      <Select
                        accessibilityLabel={t("settings.update_channel")}
                        value={settings().updateChannel}
                        onChange={(v: string | null) =>
                          updateSettings({ updateChannel: (v ?? "stable") as UpdateChannel })
                        }
                        options={[
                          { value: "stable", label: t("settings.channel_stable") },
                          { value: "nightly", label: t("settings.channel_nightly") },
                        ]}
                      />
                    </View>
                  </SettingsItem>

                  <SettingsItem label={t("settings.auto_check_updates")}>
                    <Switch
                      checked={settings().autoCheckUpdates}
                      onChange={(autoCheckUpdates: boolean) => updateSettings({ autoCheckUpdates })}
                    />
                  </SettingsItem>

                  <SettingsItem
                    label={t("settings.version_label", {
                      version: versionInfo.version,
                      build: versionInfo.build,
                    })}
                  >
                    <Button
                      variant="primary"
                      size="xs"
                      busy={isCheckingOrDownloading()}
                      label={t("settings.check_now")}
                      onPress={() => void runUpdateCheck(false)}
                    />
                  </SettingsItem>
                </SettingsGroup>

                {upd().kind !== "idle" && (
                  <View
                    class="flex-row items-center justify-between gap-3 border border-border bg-card px-3.5 py-2.5"
                    style={{ borderRadius: 10, borderCurve: "continuous" }}
                  >
                    <View class="min-w-0 flex-1 gap-0.5">
                      <Text class="text-xs font-medium text-foreground">
                        {(() => {
                          const s = upd();
                          switch (s.kind) {
                            case "upToDate":
                              return t("settings.update_up_to_date", { version: s.version });
                            case "available":
                              return t("settings.update_available", { version: s.update.version });
                            case "downloading":
                              return t("settings.update_downloading", { percent: s.percent });
                            case "ready":
                              return t("settings.update_ready_restart");
                            case "dev":
                              return t("settings.update_dev_notice");
                            case "error":
                              return t("settings.update_failed", { error: s.message });
                            default:
                              return "";
                          }
                        })()}
                      </Text>
                    </View>
                    {upd().kind === "available" && (
                      <Button
                        variant="primary"
                        size="xs"
                        label={t("settings.install_and_restart")}
                        onPress={() => void downloadAvailableUpdate()}
                      />
                    )}
                    {upd().kind === "ready" && (
                      <View class="flex-row items-center gap-1.5">
                        <Button
                          variant="outline"
                          size="xs"
                          label={t("settings.install_on_quit")}
                          onPress={() => void applyUpdateOnQuit()}
                        />
                        <Button
                          variant="primary"
                          size="xs"
                          label={t("settings.install_and_restart")}
                          onPress={() => void applyUpdateRestart()}
                        />
                      </View>
                    )}
                  </View>
                )}
              </View>
            )}

            {/* About tab */}
            {tab() === "about" && (
              <SettingsGroup>
                <View class="items-center gap-3 px-6 py-8">
                  <View
                    class="size-14 items-center justify-center bg-primary"
                    style={{ borderRadius: 14, borderCurve: "continuous" }}
                  >
                    <Icon name="database" size={28} color="#FFFFFF" />
                  </View>
                  <View class="items-center gap-1">
                    <Text class="text-lg font-bold text-foreground">{t("app.name")}</Text>
                    <Text class="text-xs text-muted-foreground">{t("app.tagline")}</Text>
                  </View>
                  <Badge
                    label={t("settings.version_label", {
                      version: versionInfo.version,
                      build: versionInfo.build,
                    })}
                    tone="primary"
                  />
                </View>
              </SettingsGroup>
            )}
          </Scroll>
        </View>
      </View>
    );
  };

  if (desktopAvailable) {
    const isMac = platform.os === "macos";
    return (
      <Window
        id="settings"
        kind="normal"
        open={settingsOpen()}
        onOpenChange={({ open }) => settingsOpen.set(open)}
        title={t("settings.title")}
        defaultSize={{ width: 720, height: 540 }}
        minSize={{ width: 600, height: 460 }}
        defaultPosition="center"
        titleBar={
          isMac
            ? { style: "hidden", height: 44, controlsOffset: { x: 16, y: 15 } }
            : { style: "default" }
        }
        backdrop={isMac ? "sidebar" : "none"}
        closeOnEscape
      >
        <SettingsContent />
      </Window>
    );
  }

  return (
    <ModalDialog
      testID="settings-dialog"
      open={settingsOpen()}
      onClose={() => settingsOpen.set(false)}
      title={t("settings.title")}
      size="lg"
    >
      <View class="h-[440px]">
        <SettingsContent />
      </View>
    </ModalDialog>
  );
}
