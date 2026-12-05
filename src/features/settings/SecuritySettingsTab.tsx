import { Text, View, signal } from "nsh";
import { t } from "nsh/i18n";
import { Badge, Button, Field, Icon } from "../../components";
import { nativeApi } from "../../lib/native";
import { refreshVaultStatus, vaultStatus } from "../../stores/connections";
import { SettingsGroup, SettingsItem } from "./SettingsShared";

/** Security & Master-Password Vault settings tab. */
export function SecuritySettingsTab() {
  const currentMasterPwd = signal("");
  const newMasterPwd = signal("");
  const confirmMasterPwd = signal("");
  const securityError = signal<string | null>(null);
  const securityNotice = signal<string | null>(null);
  const securityBusy = signal(false);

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

  return (
    <View class="gap-5">
      <SettingsGroup title={t("security.title")} footnote={t("security.subtitle")}>
        <SettingsItem
          label={t("security.mode_label")}
          description={t("security.stored_secrets", { count: vaultStatus().secretCount })}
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
                vaultStatus().locked ? t("security.status_locked") : t("security.status_unlocked")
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

      {!vaultStatus().locked && (
        <SettingsGroup
          title={
            vaultStatus().mode === "master" ? t("security.change_master") : t("security.set_master")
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
  );
}
