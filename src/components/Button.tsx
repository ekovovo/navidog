import { split, Text, type JSX } from "nsh";
import { Button as BaseButton, Tooltip as BaseTooltip, type ButtonProps as BaseButtonProps } from "nsh/base";
import { Icon, type IconName, type IconTone } from "./Icon";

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
    "bg-primary hover:opacity-90 active:scale-[0.98] focus-visible:border-ring disabled:opacity-45",
  secondary:
    "bg-secondary hover:bg-accent active:scale-[0.98] focus-visible:border-ring disabled:opacity-45",
  outline:
    "bg-background border border-border hover:bg-accent active:scale-[0.98] focus-visible:border-ring disabled:opacity-45",
  ghost:
    "bg-transparent hover:bg-accent active:scale-[0.98] focus-visible:border-ring disabled:opacity-45",
  danger:
    "bg-destructive hover:opacity-90 active:scale-[0.98] focus-visible:border-ring disabled:opacity-45",
};

const TEXT_CLASSES: Record<ButtonVariant, string> = {
  primary: "text-primary-foreground font-medium",
  secondary: "text-secondary-foreground font-medium",
  outline: "text-foreground font-medium",
  ghost: "text-foreground",
  danger: "text-primary-foreground font-medium",
};

const ICON_TONES: Record<ButtonVariant, IconTone> = {
  primary: "primary-foreground",
  secondary: "foreground",
  outline: "foreground",
  ghost: "foreground",
  danger: "primary-foreground",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-6 px-2 gap-1 rounded-[5px]",
  sm: "h-7 px-2.5 gap-1.5 rounded-(--radius)",
  md: "h-8 px-3 gap-1.5 rounded-(--radius)",
};

const TEXT_SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "text-xs",
  sm: "text-xs",
  md: "text-sm",
};

const ICON_SIZES: Record<ButtonSize, number> = {
  xs: 12,
  sm: 13,
  md: 14,
};

/** Styled button wrapping `nsh/base` Button with semantic tokens and consistent states. */
export function Button(props: AppButtonProps) {
  const [own, rest] = split(props, [
    "variant",
    "size",
    "icon",
    "iconRight",
    "label",
    "children",
    "class",
    "onPress",
  ]);
  const variant = () => own.variant ?? "secondary";
  const size = () => own.size ?? "sm";

  return (
    <BaseButton
      {...rest}
      onPress={() => own.onPress?.()}
      class={`flex-row items-center justify-center transition-all duration-120 ${VARIANT_CLASSES[variant()]} ${SIZE_CLASSES[size()]} ${own.class ?? ""}`}
    >
      <If when={own.icon}>
        {(name) => <Icon name={name()} size={ICON_SIZES[size()]} tone={ICON_TONES[variant()]} />}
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
  accessibilityLabel: string;
  tooltip?: string;
  size?: ButtonSize;
  variant?: "ghost" | "outline" | "secondary" | "primary";
  active?: boolean;
  tone?: IconTone;
}

const ICON_BTN_SIZES: Record<ButtonSize, string> = {
  xs: "size-6 rounded-[5px]",
  sm: "size-7 rounded-(--radius)",
  md: "size-8 rounded-(--radius)",
};

/** Square icon-only button with mandatory accessibilityLabel and optional native Tooltip. */
export function IconButton(props: IconButtonProps) {
  const [own, rest] = split(props, [
    "icon",
    "accessibilityLabel",
    "tooltip",
    "size",
    "variant",
    "active",
    "tone",
    "class",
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
          <BaseTooltip class="rounded-(--radius) border border-border bg-popover px-2 py-1 shadow-sm">
            <Text class="text-xs text-popover-foreground">{own.tooltip}</Text>
          </BaseTooltip>
        ) : undefined
      }
      class={`items-center justify-center transition-all duration-120 ${ICON_BTN_SIZES[size()]} ${VARIANT_CLASSES[variant()]} ${
        own.active ? "bg-accent" : ""
      } ${own.class ?? ""}`}
    >
      <Icon name={own.icon} size={ICON_SIZES[size()] + 1} tone={tone()} />
    </BaseButton>
  );
}
