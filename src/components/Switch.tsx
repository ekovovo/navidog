import { Text, View } from "nsh";
import {
  Checkbox as BaseCheckbox,
  Switch as BaseSwitch,
} from "nsh/base";
import { Icon } from "./Icon";

export interface AppSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  class?: string;
}

/** Styled macOS Switch wrapping `nsh/base` Switch with animated thumb translation. */
export function Switch(props: AppSwitchProps) {
  return (
    <BaseSwitch
      checked={props.checked}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onChange={({ checked }) => props.onChange(checked)}
      class={`flex-row items-center gap-2 ${props.class ?? ""}`}
      trackClass="h-4.5 w-8 rounded-full bg-input p-0.5 transition-colors duration-120 checked:bg-primary disabled:opacity-45"
      thumbClass="size-3.5 rounded-full bg-background shadow-xs transition-transform duration-120 checked:translate-x-3.5"
    >
      <If when={props.label}>
        {(label) => <Text class="text-xs text-foreground">{label()}</Text>}
      </If>
    </BaseSwitch>
  );
}

export interface AppCheckboxProps {
  checked: boolean;
  indeterminate?: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  class?: string;
}

/** Styled Checkbox wrapping `nsh/base` Checkbox with vector check mark. */
export function Checkbox(props: AppCheckboxProps) {
  return (
    <BaseCheckbox
      checked={props.checked}
      indeterminate={props.indeterminate}
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      onChange={({ checked }) => props.onChange(checked)}
      class={`flex-row items-center gap-2 ${props.class ?? ""}`}
      indicatorClass="size-4 items-center justify-center rounded-[4px] border border-input bg-background transition-colors duration-120 checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary disabled:opacity-45"
      indicator={
        <View class="items-center justify-center">
          <If when={props.indeterminate}>
            <Icon name="minus" size={11} tone="primary-foreground" />
          </If>
          <If when={!props.indeterminate && props.checked}>
            <Icon name="check" size={11} tone="primary-foreground" />
          </If>
        </View>
      }
    >
      <If when={props.label}>
        {(label) => <Text class="text-xs text-foreground">{label()}</Text>}
      </If>
    </BaseCheckbox>
  );
}
