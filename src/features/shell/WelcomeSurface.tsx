import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import { SHORTCUTS, shortcutLabel } from "../../lib/shortcuts";
import { NavidogMark } from "../../theme/Mascot";

/** Calm, focused empty canvas inside the pinned Objects tab when no connection is active. */
export function WelcomeSurface() {
  const hints: Array<{ label: string; keys: string }> = [
    { label: t("menu.new_connection"), keys: shortcutLabel(SHORTCUTS.newConnection) },
    { label: t("menu.new_query"), keys: shortcutLabel(SHORTCUTS.newQuery) },
    { label: t("menu.quick_open"), keys: shortcutLabel(SHORTCUTS.quickOpen) },
    { label: t("menu.command_palette"), keys: shortcutLabel(SHORTCUTS.commandPalette) },
  ];

  return (
    <View class="flex-1 items-center justify-center bg-background p-10">
      <View class="w-full max-w-sm items-center gap-5">
        <NavidogMark size={48} />
        <View class="items-center gap-1.5">
          <Text class="text-lg font-semibold tracking-tight text-foreground">
            {t("app.welcome_title")}
          </Text>
          <Text class="text-center text-xs leading-5 text-muted-foreground">
            {t("app.welcome_subtitle")}
          </Text>
        </View>

        <View
          class="mt-1 w-full gap-1.5 border border-hairline bg-surface-subtle/60 px-4 py-3"
          style={{ borderRadius: 12, borderCurve: "continuous" }}
        >
          <Text class="mb-0.5 text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
            {t("app.quick_shortcuts_title")}
          </Text>
          {hints.map((h) => (
            <View class="flex-row items-center justify-between py-0.5">
              <Text class="text-xs text-foreground/85">{h.label}</Text>
              <View class="rounded bg-muted px-1.5 py-0.5">
                <Text class="font-mono text-[10.5px] text-muted-foreground">{h.keys}</Text>
              </View>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}
