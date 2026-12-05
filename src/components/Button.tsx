import { split, Text, type JSX } from "nsh";
import { Button as BaseButton, Tooltip as BaseTooltip, type ButtonProps as BaseButtonProps } from "nsh/base";
import { Icon, type IconName, type IconTone } from "./Icon";
import { Spinner } from "./Spinner";

export type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger";
export type ButtonSize = "xs" | "sm" | "md";

export interface AppButtonProps extends Omit<BaseButtonProps, "children"> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  iconRight?: IconName;
  label?: string;
  children?: JSX.Element;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-primary shadow-xs hover:opacity-90 active:scale-[0.97] focus-visible:border-ring disabled:opacity-45",
  secondary:
    "bg-card border border-border/80 shadow-xs hover:bg-accent/60 active:scale-[0.97] focus-visible:border-ring disabled:opacity-45",
  outline:
    "bg-card/80 border border-border/80 hover:bg-accent/60 active:scale-[0.97] focus-visible:border-ring disabled:opacity-45",
  ghost:
    "bg-transparent hover:bg-accent/70 active:scale-[0.97] focus-visible:border-ring disabled:opacity-45",
  danger:
    "bg-destructive shadow-xs hover:opacity-90 active:scale-[0.97] focus-visible:border-ring disabled:opacity-45",
};

const TEXT_CLASSES: Record<ButtonVariant, string> = {
  primary: "text-primary-foreground font-medium",
  secondary: "text-foreground font-medium",
  outline: "text-foreground font-medium",
  ghost: "text-foreground",
  danger: "text-primary-foreground font-medium",
};

const ICON_TONES: Record<ButtonVariant, IconTone> = {
  primary: "primary-foreground",
  secondary: "foreground",
  outline: "foreground",
  ghost: "muted-foreground",
  danger: "primary-foreground",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-6 px-2 gap-1 rounded-[6px]",
  sm: "h-7 px-2.5 gap-1.5 rounded-[7px]",
  md: "h-8 px-3.5 gap-1.5 rounded-[8px]",
};

const TEXT_SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "text-xs",
  sm: "text-[12.5px]",
  md: "text-[13px]",
};

const ICON_SIZES: Record<ButtonSize, number> = {
  xs: 13,
  sm: 14,
  md: 15,
};

/** Styled macOS-native button wrapping `nsh/base` Button with continuous squircle corners. */
export function Button(props: AppButtonProps) {
  const [own, rest] = split(props, [
    "variant",
    "size",
    "icon",
    "iconRight",
    "label",
    "children",
    "class",
    "style",
    "onPress",
  ]);
  const variant = () => own.variant ?? "secondary";
  const size = () => own.size ?? "sm";

  return (
    <BaseButton
      {...rest}
      onPress={() => own.onPress?.()}
      class={`flex-row items-center justify-center transition-all duration-120 ${VARIANT_CLASSES[variant()]} ${SIZE_CLASSES[size()]} ${own.class ?? ""}`}
      style={[{ borderCurve: "continuous" }, own.style ?? null]}
    >
      <If when={rest.busy}>
        <Spinner size={ICON_SIZES[size()]} tone={ICON_TONES[variant()]} />
      </If>
      <If when={!rest.busy && Boolean(own.icon)}>
        <Icon name={own.icon!} size={ICON_SIZES[size()]} tone={ICON_TONES[variant()]} />
      </If>
      <If when={own.label}>
        {(label) => <Text class={`${TEXT_SIZE_CLASSES[size()]} ${TEXT_CLASSES[variant()]}`}>{label()}</Text>}
      </If>
      {own.children}
      <If when={own.iconRight}>
        {(name) => <Icon name={name()} size={ICON_SIZES[size()]} tone={ICON_TONES[variant()]} />}
      </If>
    </BaseButton>
  );
}

export interface IconButtonProps extends Omit<BaseButtonProps, "children" | "accessibilityLabel"> {
  icon: IconName;
  iconSize?: number;
  accessibilityLabel: string;
  tooltip?: string;
  size?: ButtonSize;
  variant?: "ghost" | "outline" | "secondary" | "primary";
  active?: boolean;
  tone?: IconTone;
}

const ICON_BTN_SIZES: Record<ButtonSize, string> = {
  xs: "size-6 rounded-[6px]",
  sm: "size-7 rounded-[7px]",
  md: "size-8 rounded-[8px]",
};

/** Square icon-only button with mandatory accessibilityLabel and optional native Tooltip. */
export function IconButton(props: IconButtonProps) {
  const [own, rest] = split(props, [
    "icon",
    "iconSize",
    "accessibilityLabel",
    "tooltip",
    "size",
    "variant",
    "active",
    "tone",
    "class",
    "style",
    "onPress",
  ]);
  const size = () => own.size ?? "sm";
  const variant = () => own.variant ?? "ghost";
  const tone = (): IconTone => {
    if (own.tone) return own.tone;
    if (variant() === "primary") return "primary-foreground";
    if (own.active) return "primary";
    return "muted-foreground";
  };

  return (
    <BaseButton
      {...rest}
      onPress={() => own.onPress?.()}
      selected={own.active}
      accessibilityLabel={own.accessibilityLabel}
      tooltip={
        own.tooltip ? (
          <BaseTooltip class="rounded-[7px] border border-border/80 bg-popover px-2 py-1 shadow-md">
            <Text class="text-xs text-popover-foreground">{own.tooltip}</Text>
          </BaseTooltip>
        ) : undefined
      }
      class={`items-center justify-center transition-all duration-120 ${ICON_BTN_SIZES[size()]} ${VARIANT_CLASSES[variant()]} ${
        own.active ? "bg-accent/90" : ""
      } ${own.class ?? ""}`}
      style={[{ borderCurve: "continuous" }, own.style ?? null]}
    >
      <Icon name={own.icon} size={own.iconSize ?? ICON_SIZES[size()] + 1} tone={tone()} />
    </BaseButton>
  );
}
