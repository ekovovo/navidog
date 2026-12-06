import { cleanup, Clipboard, signal, Text, View, type JSX } from "nsh";
import { t } from "nsh/i18n";
import { NavidogMark } from "../theme/Mascot";
import { IconButton } from "./Button";
import { Icon } from "./Icon";
import { Spinner } from "./Spinner";

export type BadgeTone = "neutral" | "primary" | "success" | "warning" | "danger" | "pk" | "fk";

const BADGE_BG_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-muted",
  primary: "bg-primary/15",
  success: "bg-success/15",
  warning: "bg-warning/15",
  danger: "bg-destructive/15",
  pk: "bg-pk-badge/15",
  fk: "bg-fk-badge/15",
};

const BADGE_TEXT_CLASSES: Record<BadgeTone, string> = {
  neutral: "text-muted-foreground",
  primary: "text-primary",
  success: "text-success",
  warning: "text-warning",
  danger: "text-destructive",
  pk: "text-pk-badge",
  fk: "text-fk-badge",
};

export interface BadgeProps {
  label: string;
  tone?: BadgeTone;
  class?: string;
}

/** Compact pill badge using semantic theme tones. */
export function Badge(props: BadgeProps) {
  const tone = () => props.tone ?? "neutral";
  return (
    <View
      class={`self-start rounded-full px-1.5 py-0.5 ${BADGE_BG_CLASSES[tone()]} ${props.class ?? ""}`}
    >
      <Text class={`truncate text-[10px] font-medium ${BADGE_TEXT_CLASSES[tone()]}`}>
        {props.label}
      </Text>
    </View>
  );
}

/** Small icon button that copies an error message to the clipboard with brief check feedback. */
export function CopyErrorButton(props: { text: string; class?: string }) {
  const copied = signal(false);
  let timer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (timer !== null) clearTimeout(timer);
  });

  const copy = () => {
    if (!props.text) return;
    void Clipboard.writeText(props.text);
    copied.set(true);
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      copied.set(false);
      timer = null;
    }, 1400);
  };

  return (
    <IconButton
      icon={copied() ? "check" : "copy"}
      size="xs"
      tone={copied() ? "success" : "destructive"}
      accessibilityLabel={t("common.copy")}
      tooltip={t("common.copy")}
      onPress={copy}
      class={`shrink-0 ${props.class ?? ""}`}
    />
  );
}

export interface ErrorBannerProps {
  message: string;
  /** "banner": full-width top bar; "box": bordered rounded alert card; "inline": compact row for forms/modals. */
  variant?: "banner" | "box" | "inline";
  mono?: boolean;
  onDismiss?: () => void;
  testID?: string;
  class?: string;
}

/** Consistent error display with a one-click copy icon and optional dismiss button. */
export function ErrorBanner(props: ErrorBannerProps) {
  const variant = () => props.variant ?? "banner";
  const containerClass = () => {
    switch (variant()) {
      case "box":
        return "flex-row items-center gap-2 border border-destructive/40 bg-destructive/10 px-3 py-2";
      case "inline":
        return "flex-row items-start justify-between gap-1.5";
      default:
        return "flex-row items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5";
    }
  };

  return (
    <View
      testID={props.testID}
      class={`${containerClass()} ${props.class ?? ""}`}
      style={variant() === "box" ? { borderRadius: 8, borderCurve: "continuous" } : undefined}
    >
      <If when={variant() === "box"}>
        <Icon name="alert-triangle" size={14} tone="destructive" class="shrink-0" />
      </If>
      <Text
        class={`flex-1 text-destructive ${
          props.mono ? "font-mono text-[11px]" : "text-xs"
        }`}
      >
        {props.message}
      </Text>
      <View class="shrink-0 flex-row items-center gap-0.5">
        <CopyErrorButton text={props.message} />
        <If when={Boolean(props.onDismiss)}>
          <IconButton
            icon="x"
            size="xs"
            accessibilityLabel={t("common.close")}
            onPress={() => props.onDismiss?.()}
          />
        </If>
      </View>
    </View>
  );
}

/** Hairline horizontal or vertical divider (centered cleanly inside flex rows). */
export function Separator(props: { vertical?: boolean; class?: string }) {
  return (
    <View
      class={
        props.vertical
          ? `h-4 w-px self-center bg-border/80 ${props.class ?? ""}`
          : `h-px w-full bg-border/80 ${props.class ?? ""}`
      }
    />
  );
}

/** Compact inline macOS loading indicator (rotating spinner glyph + optional label). */
export function LoadingIndicator(props: { label?: string; class?: string; size?: number }) {
  return (
    <View class={`flex-row items-center gap-1.5 ${props.class ?? ""}`}>
      <Spinner size={props.size ?? 12} tone="muted-foreground" />
      <If when={props.label}>
        {(lbl) => <Text class="text-[11px] text-muted-foreground">{lbl()}</Text>}
      </If>
    </View>
  );
}

/** Subtle centered loading pill for empty panels (e.g. query execution or initial inspector fetch). */
export function LoadingOverlay(props: { label?: string }) {
  return (
    <View class="flex-1 items-center justify-center bg-background/60 p-6">
      <View
        class="flex-row items-center gap-2 border border-hairline bg-card/95 px-3 py-1.5 shadow-sm"
        style={{ borderRadius: 9, borderCurve: "continuous" }}
      >
        <Spinner size={13} tone="primary" />
        <Text class="text-xs font-medium text-foreground">{props.label ?? "Loading…"}</Text>
      </View>
    </View>
  );
}

export interface EmptyStateProps {
  title: string;
  description?: string;
  showMark?: boolean;
  action?: JSX.Element;
  class?: string;
}

/** Quiet centered empty state with optional minimalist Navidog line-art mark. */
export function EmptyState(props: EmptyStateProps) {
  return (
    <View class={`flex-1 items-center justify-center gap-3 p-8 ${props.class ?? ""}`}>
      <If when={props.showMark}>
        <NavidogMark size={44} muted />
      </If>
      <View class="max-w-sm items-center gap-1">
        <Text class="text-center text-sm font-medium text-foreground">{props.title}</Text>
        <If when={props.description}>
          {(desc) => (
            <Text class="text-center text-xs text-muted-foreground">{desc()}</Text>
          )}
        </If>
      </View>
      {"action" in props && <View class="mt-1">{props.action}</View>}
    </View>
  );
}
