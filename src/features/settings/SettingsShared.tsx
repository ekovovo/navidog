import { Text, View } from "nsh";

/** macOS System Settings grouped section with continuous squircle corners. */
export function SettingsGroup(props: {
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
export function SettingsItem(props: {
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
