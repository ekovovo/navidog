import { Text, View, type JSX } from "nsh";
import { Progress } from "nsh/base";
import { NavidogMark } from "../theme/Mascot";

export type BadgeTone = "neutral" | "primary" | "success" | "warning" | "danger" | "pk" | "fk";

const BADGE_CLASSES: Record<BadgeTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  primary: "bg-primary/15 text-primary",
  success: "bg-success/15 text-success",
  warning: "bg-warning/15 text-warning",
  danger: "bg-destructive/15 text-destructive",
  pk: "bg-pk-badge/15 text-pk-badge",
  fk: "bg-fk-badge/15 text-fk-badge",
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
    <View class={`rounded-full px-1.5 py-0.5 ${BADGE_CLASSES[tone()]} ${props.class ?? ""}`}>
      <Text class={`text-[10px] font-medium ${BADGE_CLASSES[tone()]}`}>{props.label}</Text>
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

/** Compact inline macOS loading indicator (indeterminate progress bar + optional label). */
export function LoadingIndicator(props: { label?: string; class?: string }) {
  return (
    <View class={`flex-row items-center gap-2 ${props.class ?? ""}`}>
      <Progress
        indeterminate
        class="h-1 w-14 overflow-hidden rounded-full bg-muted"
        accessibilityLabel={props.label ?? "Loading"}
      />
      <If when={props.label}>
        {(lbl) => <Text class="text-[11px] text-muted-foreground">{lbl()}</Text>}
      </If>
    </View>
  );
}

/** Centered translucent loading veil for data tables, inspectors, and panels. */
export function LoadingOverlay(props: { label?: string }) {
  return (
    <View class="flex-1 items-center justify-center bg-background/70 p-6">
      <View
        class="flex-row items-center gap-2.5 border border-border bg-card px-3.5 py-2 shadow-sm"
        style={{ borderRadius: 10, borderCurve: "continuous" }}
      >
        <Progress
          indeterminate
          class="h-1.5 w-16 overflow-hidden rounded-full bg-muted"
          accessibilityLabel={props.label ?? "Loading"}
        />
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
      <If when={props.action}>{(action) => <View class="mt-1">{action()}</View>}</If>
    </View>
  );
}
