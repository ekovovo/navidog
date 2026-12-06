import { Text, View } from "nsh";
import { TextView } from "nsh/base";
import { t } from "nsh/i18n";
import { Button, CopyErrorButton, Select, Switch } from "../../components";
import { settings, updateSettings, type UpdateChannel } from "../../stores/settings";
import {
  applyUpdateOnQuit,
  applyUpdateRestart,
  downloadAvailableUpdate,
  getAppVersionLabel,
  runUpdateCheck,
  updateStatus,
} from "../../stores/updater";
import { SettingsGroup, SettingsItem } from "./SettingsShared";

/** Software updates settings tab. */
export function UpdatesSettingsTab() {
  const versionInfo = getAppVersionLabel();
  const upd = () => updateStatus();
  const isCheckingOrDownloading = () => {
    const k = upd().kind;
    return k === "checking" || k === "downloading";
  };

  return (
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
            <Text
              class={`text-xs font-medium ${
                upd().kind === "error" ? "text-destructive" : "text-foreground"
              }`}
            >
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
          {upd().kind === "error" && (
            <CopyErrorButton
              text={t("settings.update_failed", {
                error: (upd() as { kind: "error"; message: string }).message,
              })}
            />
          )}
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

      {(() => {
        const s = upd();
        const notes =
          s.kind === "available" || s.kind === "downloading" || s.kind === "ready"
            ? (s.update.notes?.trim() ?? "")
            : "";
        if (!notes) return null;
        return (
          <SettingsGroup title={t("settings.update_notes")}>
            <View class="px-3.5 py-3">
              <TextView
                markdown={notes}
                selectable
                links="open"
                class="text-[13px] leading-5 text-foreground"
              />
            </View>
          </SettingsGroup>
        );
      })()}
    </View>
  );
}
