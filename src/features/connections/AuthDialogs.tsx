import { Text, View, signal } from "nsh";
import { Window, isAvailable as desktopAvailable } from "nsh/desktop";
import { t } from "nsh/i18n";
import { Button, ErrorBanner, Field, ModalDialog } from "../../components";
import { nativeApi } from "../../lib/native";
import {
  connectToConnection,
  masterUnlockPrompt,
  passwordPrompt,
  refreshVaultStatus,
} from "../../stores/connections";
import { connectionDialogState, settingsOpen } from "../../stores/workspace";

function resolveAuthParentWindow(explicitParent?: string): string {
  if (explicitParent) return explicitParent;
  if (connectionDialogState().open) return "connection-editor";
  if (settingsOpen()) return "settings";
  return "main";
}

/** Interactive prompt for connections configured with "ask password". */
export function PasswordPromptDialog() {
  const pwd = signal("");
  const ssh = signal("");
  const busy = signal(false);

  const dismiss = () => {
    passwordPrompt.set(null);
    pwd.set("");
    ssh.set("");
  };

  const submit = async () => {
    const prompt = passwordPrompt();
    if (!prompt || busy()) return;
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

  const description = () =>
    passwordPrompt()
      ? t("connection.ask_password_prompt", { name: passwordPrompt()!.connectionName })
      : undefined;

  const Body = () => (
    <View class="gap-3">
      <Field
        label={t("connection.password")}
        value={pwd()}
        onChange={(v: string) => pwd.set(v)}
        onSubmit={() => void submit()}
        masked
      />
      {Boolean(passwordPrompt()?.needsSshSecret) && (
        <Field
          label={t("connection.ssh_password")}
          value={ssh()}
          onChange={(v: string) => ssh.set(v)}
          onSubmit={() => void submit()}
          masked
        />
      )}
      {passwordPrompt()?.error && (
        <ErrorBanner message={passwordPrompt()!.error!} variant="inline" />
      )}
    </View>
  );

  const Footer = () => (
    <View class="flex-row items-center justify-end gap-2">
      <Button variant="outline" size="sm" label={t("common.cancel")} onPress={dismiss} />
      <Button
        variant="primary"
        size="sm"
        busy={busy()}
        label={t("navigator.action_open_conn")}
        onPress={() => void submit()}
      />
    </View>
  );

  if (desktopAvailable) {
    return (
      <Window
        id="password-prompt"
        kind="dialog"
        modal
        parent={resolveAuthParentWindow(passwordPrompt()?.parentWindowId)}
        open={passwordPrompt() !== null}
        onOpenChange={({ open }) => {
          if (!open) dismiss();
        }}
        title={t("connection.ask_password_title")}
        defaultSize={{
          width: 400,
          height: passwordPrompt()?.needsSshSecret ? 296 : 232,
        }}
        defaultPosition="parentCenter"
        resizable={false}
        closeOnEscape
      >
        <View testID="password-prompt-dialog" class="flex-1 justify-between bg-background">
          <View class="gap-3 p-4">
            {description() && (
              <Text class="text-xs text-muted-foreground">{description()}</Text>
            )}
            <Body />
          </View>
          <View class="border-t border-hairline bg-surface-subtle/60 px-4 py-2.5">
            <Footer />
          </View>
        </View>
      </Window>
    );
  }

  return (
    <ModalDialog
      testID="password-prompt-dialog"
      open={passwordPrompt() !== null}
      onClose={dismiss}
      title={t("connection.ask_password_title")}
      description={description()}
      size="sm"
      footer={<Footer />}
    >
      <Body />
    </ModalDialog>
  );
}

/** Single-prompt dialog to unlock the master-password encrypted credential vault once per session. */
export function MasterUnlockDialog() {
  const masterPwd = signal("");
  const busy = signal(false);

  const dismiss = () => {
    masterUnlockPrompt.set(null);
    masterPwd.set("");
  };

  const submit = () => {
    const prompt = masterUnlockPrompt();
    if (!prompt || busy()) return;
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

  const Body = () => (
    <View class="gap-3">
      <Field
        label={t("security.current_password")}
        value={masterPwd()}
        onChange={(v: string) => masterPwd.set(v)}
        onSubmit={submit}
        masked
      />
      {masterUnlockPrompt()?.error && (
        <ErrorBanner message={masterUnlockPrompt()!.error!} variant="inline" />
      )}
    </View>
  );

  const Footer = () => (
    <View class="flex-row items-center justify-end gap-2">
      <Button variant="outline" size="sm" label={t("common.cancel")} onPress={dismiss} />
      <Button
        variant="primary"
        size="sm"
        busy={busy()}
        label={t("security.unlock_cta")}
        onPress={submit}
      />
    </View>
  );

  if (desktopAvailable) {
    return (
      <Window
        id="master-unlock"
        kind="dialog"
        modal
        parent={resolveAuthParentWindow(masterUnlockPrompt()?.parentWindowId)}
        open={masterUnlockPrompt() !== null}
        onOpenChange={({ open }) => {
          if (!open) dismiss();
        }}
        title={t("security.unlock_title")}
        defaultSize={{ width: 400, height: 232 }}
        defaultPosition="parentCenter"
        resizable={false}
        closeOnEscape
      >
        <View testID="master-unlock-dialog" class="flex-1 justify-between bg-background">
          <View class="gap-3 p-4">
            <Text class="text-xs text-muted-foreground">{t("security.unlock_prompt")}</Text>
            <Body />
          </View>
          <View class="border-t border-hairline bg-surface-subtle/60 px-4 py-2.5">
            <Footer />
          </View>
        </View>
      </Window>
    );
  }

  return (
    <ModalDialog
      testID="master-unlock-dialog"
      open={masterUnlockPrompt() !== null}
      onClose={dismiss}
      title={t("security.unlock_title")}
      description={t("security.unlock_prompt")}
      size="sm"
      footer={<Footer />}
    >
      <Body />
    </ModalDialog>
  );
}
