import { effect, signal, Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  Button,
  ModalDialog,
  Select,
  Separator,
  Switch,
  Tabs,
  TextInput,
} from "../../components";
import { NavidogMark } from "../../theme/Mascot";
import { ACCENT_PRESETS, type AccentPreset, type AppearanceMode } from "../../theme/accents";
import {
  settings,
  updateSettings,
  type LanguageMode,
  type UpdateChannel,
} from "../../stores/settings";
import {
  applyUpdateOnQuit,
  applyUpdateRestart,
  downloadAvailableUpdate,
  getAppVersionLabel,
  runUpdateCheck,
  updateStatus,
} from "../../stores/updater";
import { settingsInitialTab, settingsOpen } from "../../stores/workspace";

const ACCENTS: AccentPreset[] = ["blue", "indigo", "graphite", "emerald"];

function AccentSwatch(props: { preset: AccentPreset; label: string }) {
  const selected = () => settings().accent === props.preset;
  const color = () => ACCENT_PRESETS[props.preset].swatch;

  return (
    <Button
      variant={selected() ? "secondary" : "outline"}
      size="sm"
      accessibilityLabel={props.label}
      selected={selected()}
      onPress={() => updateSettings({ accent: props.preset })}
      class={selected() ? "border border-primary" : ""}
    >
      <View
        class="size-3 rounded-full"
        style={{ backgroundColor: color() }}
      />
      <Text class="text-xs text-foreground">{props.label}</Text>
    </Button>
  );
}

/** Tabbed Preferences / Settings modal covering Appearance, Editor, Updates, and About. */
export function SettingsDialog() {
  const activeTab = signal<"general" | "editor" | "updates" | "about">("general");

  effect(() => {
    if (settingsOpen()) {
      activeTab.set(settingsInitialTab());
    }
  });

  const versionInfo = getAppVersionLabel();

  return (
    <ModalDialog
      open={settingsOpen()}
      onClose={() => settingsOpen.set(false)}
      title={t("settings.title")}
      size="md"
      testID="settings-dialog"
      footer={
        <Button
          variant="primary"
          label={t("common.close")}
          onPress={() => settingsOpen.set(false)}
        />
      }
    >
      <View class="gap-4">
        <Tabs
          value={activeTab()}
          variant="segmented"
          accessibilityLabel={t("settings.title")}
          items={[
            { id: "general", label: t("settings.tab_general"), icon: "settings" },
            { id: "editor", label: t("settings.tab_editor"), icon: "code" },
            { id: "updates", label: t("settings.tab_updates"), icon: "download" },
            { id: "about", label: t("settings.tab_about"), icon: "info" },
          ]}
          onChange={(id) =>
            activeTab.set(id as "general" | "editor" | "updates" | "about")
          }
        />

        <If when={activeTab() === "general"}>
          <View class="gap-4 py-1">
            <View class="gap-1.5">
              <Text class="text-xs font-medium text-foreground">
                {t("settings.appearance")}
              </Text>
              <Tabs
                value={settings().appearance}
                variant="segmented"
                accessibilityLabel={t("settings.appearance")}
                items={[
                  { id: "system", label: t("settings.appearance_system") },
                  { id: "light", label: t("settings.appearance_light") },
                  { id: "dark", label: t("settings.appearance_dark") },
                ]}
                onChange={(id) => updateSettings({ appearance: id as AppearanceMode })}
              />
            </View>

            <View class="gap-1.5">
              <Text class="text-xs font-medium text-foreground">
                {t("settings.accent_color")}
              </Text>
              <View class="flex-row flex-wrap gap-2">
                <Each of={ACCENTS} key={(p) => p}>
                  {(preset) => (
                    <AccentSwatch
                      preset={preset()}
                      label={
                        preset() === "blue"
                          ? t("settings.accent_blue")
                          : preset() === "indigo"
                            ? t("settings.accent_indigo")
                            : preset() === "graphite"
                              ? t("settings.accent_graphite")
                              : t("settings.accent_emerald")
                      }
                    />
                  )}
                </Each>
              </View>
            </View>

            <Separator />

            <View class="flex-row items-center justify-between gap-4">
              <Text class="text-xs font-medium text-foreground">
                {t("settings.language")}
              </Text>
              <Select
                class="w-48"
                accessibilityLabel={t("settings.language")}
                value={settings().language}
                options={[
                  { value: "system", label: t("settings.language_system") },
                  { value: "en", label: t("settings.language_en") },
                  { value: "zh-CN", label: t("settings.language_zh") },
                ]}
                onChange={(v) => {
                  if (v) updateSettings({ language: v as LanguageMode });
                }}
              />
            </View>
          </View>
        </If>

        <If when={activeTab() === "editor"}>
          <View class="gap-3.5 py-1">
            <View class="flex-row items-center justify-between gap-4">
              <Text class="text-xs font-medium text-foreground">
                {t("settings.page_size")}
              </Text>
              <TextInput
                class="w-28"
                monospace
                accessibilityLabel={t("settings.page_size")}
                value={String(settings().pageSize)}
                onChange={(v) => {
                  const n = Number.parseInt(v, 10);
                  if (!Number.isNaN(n) && n >= 50 && n <= 10000) {
                    updateSettings({ pageSize: n });
                  }
                }}
              />
            </View>

            <View class="flex-row items-center justify-between gap-4">
              <Text class="text-xs font-medium text-foreground">
                {t("settings.editor_font_size")}
              </Text>
              <TextInput
                class="w-28"
                monospace
                accessibilityLabel={t("settings.editor_font_size")}
                value={String(settings().editorFontSize)}
                onChange={(v) => {
                  const n = Number.parseInt(v, 10);
                  if (!Number.isNaN(n) && n >= 10 && n <= 24) {
                    updateSettings({ editorFontSize: n });
                  }
                }}
              />
            </View>

            <View class="flex-row items-center justify-between gap-4">
              <Text class="text-xs font-medium text-foreground">
                {t("settings.grid_font_size")}
              </Text>
              <TextInput
                class="w-28"
                monospace
                accessibilityLabel={t("settings.grid_font_size")}
                value={String(settings().gridFontSize)}
                onChange={(v) => {
                  const n = Number.parseInt(v, 10);
                  if (!Number.isNaN(n) && n >= 10 && n <= 20) {
                    updateSettings({ gridFontSize: n });
                  }
                }}
              />
            </View>

            <Separator />

            <Switch
              checked={settings().autoCommit}
              label={t("settings.auto_commit")}
              onChange={(checked) => updateSettings({ autoCommit: checked })}
            />
          </View>
        </If>

        <If when={activeTab() === "updates"}>
          <View class="gap-3.5 py-1">
            <View class="flex-row items-center justify-between gap-4">
              <Text class="text-xs font-medium text-foreground">
                {t("settings.update_channel")}
              </Text>
              <Select
                class="w-52"
                accessibilityLabel={t("settings.update_channel")}
                value={settings().updateChannel}
                options={[
                  { value: "stable", label: t("settings.channel_stable") },
                  { value: "nightly", label: t("settings.channel_nightly") },
                ]}
                onChange={(v) => {
                  if (v) updateSettings({ updateChannel: v as UpdateChannel });
                }}
              />
            </View>

            <Switch
              checked={settings().autoCheckUpdates}
              label={t("settings.auto_check_updates")}
              onChange={(checked) => updateSettings({ autoCheckUpdates: checked })}
            />

            <Separator />

            <View class="gap-2 rounded-lg border border-border bg-surface-subtle p-3">
              <View class="flex-row items-center justify-between">
                <Text class="text-xs text-muted-foreground">
                  {t("settings.version_label", {
                    version: versionInfo.version,
                    build: versionInfo.build,
                  })}
                </Text>
                <Button
                  variant="outline"
                  size="sm"
                  icon="refresh"
                  label={t("settings.check_now")}
                  disabled={updateStatus().kind === "checking" || updateStatus().kind === "downloading"}
                  onPress={() => void runUpdateCheck(false)}
                />
              </View>

              <If when={updateStatus().kind === "checking"}>
                <Text class="text-xs text-muted-foreground">{t("app.loading")}</Text>
              </If>

              <If when={updateStatus().kind === "dev"}>
                <Text class="text-xs text-muted-foreground">
                  {t("settings.update_dev_notice")}
                </Text>
              </If>

              <If when={updateStatus().kind === "upToDate"}>
                <Text class="text-xs text-success">
                  {t("settings.update_up_to_date", {
                    version:
                      updateStatus().kind === "upToDate"
                        ? (updateStatus() as { kind: "upToDate"; version: string }).version
                        : versionInfo.version,
                  })}
                </Text>
              </If>

              <If when={updateStatus().kind === "available"}>
                <View class="gap-2">
                  <Text class="text-xs font-medium text-foreground">
                    {t("settings.update_available", {
                      version:
                        updateStatus().kind === "available"
                          ? (updateStatus() as { kind: "available"; update: { version: string } }).update.version
                          : "",
                    })}
                  </Text>
                  <View class="flex-row gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      icon="download"
                      label={t("settings.install_and_restart")}
                      onPress={() => void downloadAvailableUpdate()}
                    />
                  </View>
                </View>
              </If>

              <If when={updateStatus().kind === "downloading"}>
                <Text class="text-xs text-primary">
                  {t("settings.update_downloading", {
                    percent:
                      updateStatus().kind === "downloading"
                        ? (updateStatus() as { kind: "downloading"; percent: number }).percent
                        : 0,
                  })}
                </Text>
              </If>

              <If when={updateStatus().kind === "ready"}>
                <View class="gap-2">
                  <Text class="text-xs font-medium text-success">
                    {t("settings.update_ready_restart")}
                  </Text>
                  <View class="flex-row gap-2">
                    <Button
                      variant="primary"
                      size="sm"
                      label={t("settings.install_and_restart")}
                      onPress={() => void applyUpdateRestart()}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      label={t("settings.install_on_quit")}
                      onPress={() => void applyUpdateOnQuit()}
                    />
                  </View>
                </View>
              </If>

              <If when={updateStatus().kind === "error"}>
                <Text class="text-xs text-destructive">
                  {t("settings.update_failed", {
                    error:
                      updateStatus().kind === "error"
                        ? (updateStatus() as { kind: "error"; message: string }).message
                        : "",
                  })}
                </Text>
              </If>
            </View>
          </View>
        </If>

        <If when={activeTab() === "about"}>
          <View class="items-center gap-3 py-4">
            <NavidogMark size={64} />
            <View class="items-center gap-1">
              <Text class="text-base font-semibold text-foreground">{t("app.name")}</Text>
              <Text class="text-xs text-muted-foreground">{t("app.tagline")}</Text>
              <Text class="mt-1 text-xs text-muted-foreground">
                {t("settings.version_label", {
                  version: versionInfo.version,
                  build: versionInfo.build,
                })}
              </Text>
            </View>
          </View>
        </If>
      </View>
    </ModalDialog>
  );
}
