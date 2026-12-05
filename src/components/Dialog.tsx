import { Text, View, type JSX } from "nsh";
import { Dialog as BaseDialog } from "nsh/base";
import { Button, IconButton } from "./Button";

export interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: "sm" | "md" | "lg" | "xl";
  footer?: JSX.Element;
  children?: JSX.Element;
  testID?: string;
}

const DIALOG_WIDTHS = {
  sm: "w-[400px]",
  md: "w-[540px]",
  lg: "w-[700px]",
  xl: "w-[840px]",
} as const;

/** Centered macOS modal dialog wrapping `nsh/base` Dialog. */
export function ModalDialog(props: ModalDialogProps) {
  const size = () => props.size ?? "md";

  return (
    <BaseDialog
      open={props.open}
      animation="fade"
      accessibilityLabel={props.title}
      accessibilityDescription={props.description}
      closeOnEscape
      closeOnBackdropPress
      onOpenChange={({ open }) => {
        if (!open) props.onClose();
      }}
      backdropClass="bg-scrim"
      class="flex-1 items-center justify-center p-6"
      style={{ pointerEvents: "box-none" }}
    >
      <View
        testID={props.testID}
        macos={{ backdrop: { material: "popover", blending: "behindWindow", state: "active" } }}
        class={`${DIALOG_WIDTHS[size()]} max-h-[85%] overflow-hidden border border-border bg-popover shadow-2xl`}
        style={{
          borderRadius: 14,
          borderCurve: "continuous",
          pointerEvents: "auto",
        }}
      >
        <View class="flex-row items-center justify-between border-b border-hairline bg-surface-subtle/70 px-4 py-3">
          <View class="gap-0.5">
            <Text class="text-[13px] font-semibold text-card-foreground">{props.title}</Text>
            <If when={props.description}>
              {(desc) => <Text class="text-xs text-muted-foreground">{desc()}</Text>}
            </If>
          </View>
          <IconButton icon="x" size="xs" accessibilityLabel="Close dialog" onPress={props.onClose} />
        </View>

        <View class="flex-1 p-4">{props.children}</View>

        <If when={props.footer}>
          {(footer) => (
            <View class="flex-row items-center justify-end gap-2 border-t border-hairline bg-surface-subtle/60 px-4 py-2.5">
              {footer()}
            </View>
          )}
        </If>
      </View>
    </BaseDialog>
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  body: string;
  confirmLabel: string;
  cancelLabel: string;
  destructive?: boolean;
  busy?: boolean;
}

/** Confirmation alert dialog for destructive or guarded actions. */
export function ConfirmDialog(props: ConfirmDialogProps) {
  return (
    <ModalDialog
      open={props.open}
      onClose={props.onClose}
      title={props.title}
      size="sm"
      footer={
        <View class="flex-row items-center gap-2">
          <Button variant="outline" label={props.cancelLabel} onPress={props.onClose} />
          <Button
            variant={props.destructive ? "danger" : "primary"}
            label={props.confirmLabel}
            disabled={props.busy}
            busy={props.busy}
            onPress={props.onConfirm}
          />
        </View>
      }
    >
      <Text class="text-[13px] leading-5 text-card-foreground">{props.body}</Text>
    </ModalDialog>
  );
}
