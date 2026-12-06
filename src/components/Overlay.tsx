import { Text, View, type JSX } from "nsh";
import {
  Popover as BasePopover,
  Sheet as BaseSheet,
  Tooltip as BaseTooltip,
} from "nsh/base";
import { IconButton } from "./Button";

export interface AppTooltipProps {
  text?: string | null;
  children?: JSX.Element;
  mono?: boolean;
  delay?: number;
  placement?: "top" | "bottom" | "left" | "right";
  class?: string;
}

/** Styled floating tooltip wrapping `nsh/base` Tooltip for buttons and truncated labels. */
export function AppTooltip(props: AppTooltipProps) {
  return (
    <BaseTooltip
      delay={props.delay ?? 350}
      placement={props.placement}
      class={`max-w-[360px] rounded-[7px] border border-border/80 bg-popover px-2.5 py-1.5 shadow-md ${props.class ?? ""}`}
    >
      {"children" in props ? (
        props.children
      ) : (
        <Text
          class={`text-xs text-popover-foreground ${props.mono ? "font-mono" : ""}`}
        >
          {props.text ?? ""}
        </Text>
      )}
    </BaseTooltip>
  );
}

export interface AppPopoverProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger: JSX.Element;
  children?: JSX.Element;
  align?: "start" | "center" | "end";
  class?: string;
}

/** Styled floating popover wrapping `nsh/base` Popover. */
export function Popover(props: AppPopoverProps) {
  return (
    <BasePopover
      open={props.open}
      onOpenChange={({ open }) => props.onOpenChange?.(open)}
      trigger={props.trigger}
      align={props.align ?? "start"}
      offset={6}
      popupClass={`rounded-lg border border-border bg-popover p-3 shadow-lg ${props.class ?? ""}`}
    >
      {props.children}
    </BasePopover>
  );
}

export interface DrawerSheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  side?: "left" | "right" | "bottom";
  children?: JSX.Element;
  class?: string;
}

/** Side or bottom drawer wrapping `nsh/base` Sheet. */
export function DrawerSheet(props: DrawerSheetProps) {
  return (
    <BaseSheet
      open={props.open}
      side={props.side ?? "right"}
      accessibilityLabel={props.title}
      closeOnEscape
      closeOnBackdropPress
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
      backdropClass="bg-foreground/15"
      popupClass={`border-l border-border bg-card shadow-xl ${
        (props.side ?? "right") === "bottom" ? "max-h-[70%]" : "w-[420px]"
      } ${props.class ?? ""}`}
    >
      <View class="flex-1">
        <View class="flex-row items-center justify-between border-b border-border bg-surface-subtle px-4 py-2.5">
          <Text class="text-sm font-semibold text-card-foreground">{props.title}</Text>
          <IconButton icon="x" size="xs" accessibilityLabel="Close drawer" onPress={props.onClose} />
        </View>
        <View class="flex-1 p-4">{props.children}</View>
      </View>
    </BaseSheet>
  );
}
