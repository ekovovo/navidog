import { Text, View } from "nsh";
import { Select as BaseSelect, type SelectItem } from "nsh/base";
import { Icon } from "./Icon";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
}

export interface AppSelectProps {
  value: string | null;
  options: SelectOption[];
  onChange: (value: string | null) => void;
  placeholder?: string;
  accessibilityLabel: string;
  searchable?: boolean;
  disabled?: boolean;
  class?: string;
}

/** Styled macOS-style Select wrapping `nsh/base` Select. */
export function Select(props: AppSelectProps) {
  const items = (): SelectItem[] =>
    props.options.map((opt) => ({
      value: opt.value,
      title: opt.label,
      disabled: opt.disabled,
      group: opt.group,
    }));

  const currentLabel = () => {
    const found = props.options.find((o) => o.value === props.value);
    return found?.label ?? props.placeholder ?? "";
  };

  return (
    <BaseSelect
      value={props.value}
      items={items()}
      searchable={props.searchable}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      onChange={({ value }) => props.onChange(value)}
      class={props.class}
      trigger={
        <View class="h-7 flex-row items-center justify-between gap-2 rounded-(--radius) border border-input bg-background px-2.5 hover:bg-accent/50 focus-visible:border-ring disabled:opacity-45">
          <Text
            class={`truncate text-xs ${props.value ? "text-foreground" : "text-muted-foreground"}`}
          >
            {currentLabel()}
          </Text>
          <Icon name="chevron-down" size={12} tone="muted-foreground" />
        </View>
      }
      popupClass="rounded-lg border border-border bg-popover p-1 shadow-md"
      listClass="max-h-60"
      itemClass="h-7 flex-row items-center justify-between rounded-[5px] px-2 text-xs text-popover-foreground focus:bg-accent selected:bg-primary/10 selected:text-primary disabled:opacity-40"
      groupClass="px-2 py-1 text-xs font-medium text-muted-foreground"
      searchClass="mb-1 h-7 rounded-(--radius) border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground"
    />
  );
}
