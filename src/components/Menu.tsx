import { Text, View, type JSX } from "nsh";
import {
  ContextMenu as BaseContextMenu,
  Menu as BaseMenu,
  MenuItem as BaseMenuItem,
  MenuSeparator as BaseMenuSeparator,
} from "nsh/base";
import { Icon, type IconName } from "./Icon";

export interface AppMenuItemProps {
  label: string;
  icon?: IconName;
  shortcut?: string;
  destructive?: boolean;
  disabled?: boolean;
  checked?: boolean;
  onSelect: () => void;
}

/** Styled menu row wrapping `nsh/base` MenuItem. */
export function DropdownMenuItem(props: AppMenuItemProps) {
  return (
    <BaseMenuItem
      destructive={props.destructive}
      disabled={props.disabled}
      checked={props.checked}
      onSelect={props.onSelect}
      class="group h-7 flex-row items-center justify-between gap-4 rounded-[5px] px-2.5 transition-colors duration-120 hover:bg-accent focus:bg-accent data-destructive:hover:bg-destructive/10 disabled:opacity-40"
    >
      <View class="flex-row items-center gap-2">
        <If when={props.icon}>
          {(icon) => (
            <Icon
              name={icon()}
              size={13}
              tone={props.destructive ? "destructive" : "muted-foreground"}
            />
          )}
        </If>
        <Text
          class={`text-xs ${
            props.destructive ? "text-destructive" : "text-popover-foreground"
          }`}
        >
          {props.label}
        </Text>
      </View>
      <If when={props.shortcut}>
        {(shortcut) => (
          <Text class="text-[11px] text-muted-foreground">{shortcut()}</Text>
        )}
      </If>
    </BaseMenuItem>
  );
}

/** Hairline separator for dropdown and context menus. */
export function DropdownMenuSeparator() {
  return <BaseMenuSeparator class="my-1 h-px bg-border" />;
}

export interface DropdownMenuProps {
  trigger: JSX.Element;
  children?: JSX.Element;
  align?: "start" | "center" | "end";
}

/** Styled popup menu wrapping `nsh/base` Menu. */
export function DropdownMenu(props: DropdownMenuProps) {
  return (
    <BaseMenu
      trigger={props.trigger}
      align={props.align ?? "start"}
      offset={4}
      popupClass="min-w-44 rounded-lg border border-border bg-popover p-1 shadow-lg"
    >
      {props.children}
    </BaseMenu>
  );
}

export interface ContextMenuProps {
  trigger: JSX.Element;
  children?: JSX.Element;
  disabled?: boolean;
}

/** Styled right-click context menu wrapping `nsh/base` ContextMenu. */
export function AppContextMenu(props: ContextMenuProps) {
  return (
    <BaseContextMenu
      trigger={props.trigger}
      disabled={props.disabled}
      offset={2}
      popupClass="min-w-44 rounded-lg border border-border bg-popover p-1 shadow-lg"
    >
      {props.children}
    </BaseContextMenu>
  );
}
