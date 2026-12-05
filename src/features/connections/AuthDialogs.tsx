import { Text, View, signal } from "nsh";
import { t } from "nsh/i18n";
import { Button, Field, ModalDialog } from "../../components";
import { nativeApi } from "../../lib/native";
import {
  connectToConnection,
  masterUnlockPrompt,
  passwordPrompt,
  refreshVaultStatus,
} from "../../stores/connections";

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
