import { signal, split, Text, View, type InputRef, type ViewRef } from "nsh";
import { Input as BaseInput, type InputProps as BaseInputProps } from "nsh/base";
import { CopyErrorButton } from "./Badge";
import { Icon } from "./Icon";
import { IconButton } from "./Button";

export interface TextInputProps extends Omit<BaseInputProps, "onChange"> {
  value: string;
  onChange: (value: string) => void;
  invalid?: boolean;
  monospace?: boolean;
  size?: "xs" | "sm" | "md";
}

const INPUT_SIZE_CLASSES = {
  xs: "h-6 px-2 text-xs",
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-2.5 text-sm",
} as const;

/** Styled single-line or multiline text input wrapping `nsh/base` Input. */
export function TextInput(props: TextInputProps) {
  const [own, rest] = split(props, ["value", "onChange", "invalid", "monospace", "size", "class"]);
  const size = () => own.size ?? "sm";

  return (
    <BaseInput
      {...rest}
      value={own.value}
      onChange={({ value }) => own.onChange(value)}
      accessibilityState={{ invalid: !!own.invalid }}
      class={`rounded-[7px] border bg-card text-foreground placeholder:text-muted-foreground transition-colors duration-120 ${
        rest.multiline ? "min-h-20 p-2 text-xs" : INPUT_SIZE_CLASSES[size()]
      } ${own.monospace ? "font-mono" : ""} ${
        own.invalid ? "border-destructive" : "border-border focus-visible:border-primary"
      } ${own.class ?? ""}`}
      style={{ borderCurve: "continuous" }}
    />
  );
}

export interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  accessibilityLabel?: string;
  onSubmit?: () => void;
  ref?: (node: InputRef) => void;
  class?: string;
}

/** Compact macOS-style search field with leading search icon and clear affordance. */
export function SearchInput(props: SearchInputProps) {
  return (
    <View
      class={`h-7 flex-row items-center gap-1.5 rounded-[7px] border border-border/80 bg-card px-2 focus-within:border-primary ${
        props.class ?? ""
      }`}
      style={{ borderCurve: "continuous" }}
    >
      <Icon name="search" size={13} tone="muted-foreground" />
      <BaseInput
        ref={props.ref}
        value={props.value}
        placeholder={props.placeholder}
        accessibilityLabel={props.accessibilityLabel ?? props.placeholder ?? "Search"}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={() => props.onSubmit?.()}
        class="flex-1 bg-transparent text-xs text-foreground placeholder:text-muted-foreground"
      />
      <If when={props.value.length > 0}>
        <IconButton
          icon="x"
          size="xs"
          accessibilityLabel="Clear search"
          onPress={() => props.onChange("")}
        />
      </If>
    </View>
  );
}

export interface FieldProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  help?: string;
  error?: string | null;
  masked?: boolean;
  multiline?: boolean;
  monospace?: boolean;
  disabled?: boolean;
  onSubmit?: () => void;
  ref?: (input: InputRef) => void;
  class?: string;
}

/** Labeled form field with wired accessibility label and error/help description. */
export function Field(props: FieldProps) {
  const hintRef = signal<ViewRef>();
  const message = () => props.error ?? props.help;

  return (
    <View class={`gap-1 ${props.class ?? ""}`}>
      <Text class="text-xs font-medium text-foreground">{props.label}</Text>
      <TextInput
        ref={props.ref}
        value={props.value}
        onChange={props.onChange}
        placeholder={props.placeholder}
        masked={props.masked}
        multiline={props.multiline}
        monospace={props.monospace}
        disabled={props.disabled}
        invalid={!!props.error}
        accessibilityLabel={props.label}
        accessibilityDescribedBy={message() ? hintRef() ?? null : null}
        onSubmit={props.onSubmit}
      />
      <If when={message()}>
        {(msg) => (
          <View class="flex-row items-start justify-between gap-1.5">
            <Text
              ref={hintRef}
              class={`flex-1 text-xs ${props.error ? "text-destructive" : "text-muted-foreground"}`}
            >
              {msg()}
            </Text>
            <If when={Boolean(props.error)}>
              <CopyErrorButton text={msg()} />
            </If>
          </View>
        )}
      </If>
    </View>
  );
}
