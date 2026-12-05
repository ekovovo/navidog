import {
  Animated,
  cleanup,
  createAnimatedValue,
  Easing,
  effect,
  reduceMotion,
  signal,
  Text,
  View,
} from "nsh";
import { Button as BaseButton, Tooltip as BaseTooltip } from "nsh/base";
import { Icon, type IconName, type IconTone } from "./Icon";
import type { ButtonSize } from "./Button";

/** One full revolution of linear spin (aligned with GPUI Spinner's 800ms cycle). */
export const SPIN_CYCLE_MS = 800;

/** Minimum visible spin duration on RefreshButton (400ms = half a turn at 800ms/turn). */
export const HALF_TURN_MS = 400;

export interface SpinnerProps {
  /** Icon to rotate (defaults to `"loader"`). */
  icon?: IconName;
  size?: number;
  tone?: IconTone;
  /** Whether the rotation loop is currently active (defaults to `true`). */
  spinning?: boolean;
  class?: string;
}

/**
 * Crisp linear rotating glyph spinner (replaces wide horizontal progress bars).
 * Respects system `reduceMotion()` by pausing rotation while keeping the glyph visible.
 */
export function Spinner(props: SpinnerProps) {
  const angle = createAnimatedValue(0);
  let activeLoop: ReturnType<typeof Animated.loop> | null = null;

  const stopLoop = () => {
    if (activeLoop) {
      activeLoop.stop();
      activeLoop = null;
    }
  };

  effect(() => {
    const shouldSpin = (props.spinning ?? true) && !reduceMotion();
    stopLoop();
    if (!shouldSpin) {
      angle.set(0);
      return;
    }
    angle.set(0);
    activeLoop = Animated.loop(
      Animated.timing(angle, {
        toValue: 360,
        duration: SPIN_CYCLE_MS,
        easing: Easing.linear,
      }),
      { resetBeforeIteration: true },
    );
    activeLoop.start();
  });

  cleanup(stopLoop);

  return (
    <View
      class={`items-center justify-center ${props.class ?? ""}`}
      style={{ rotate: angle }}
    >
      <Icon
        name={props.icon ?? "loader"}
        size={props.size ?? 13}
        tone={props.tone ?? "muted-foreground"}
      />
    </View>
  );
}

export interface RefreshButtonProps {
  /** Whether the underlying fetch/reload is currently in progress. */
  loading: boolean;
  onPress: () => void;
  accessibilityLabel: string;
  tooltip?: string;
  /** Optional text label rendered beside the spinning icon. */
  label?: string;
  size?: ButtonSize;
  variant?: "ghost" | "outline" | "secondary";
  /** Disables the button only when truly unavailable (never while merely spinning). */
  disabled?: boolean;
  class?: string;
}

const ICON_BTN_SIZES: Record<ButtonSize, string> = {
  xs: "size-6 rounded-[6px]",
  sm: "size-7 rounded-[7px]",
  md: "size-8 rounded-[8px]",
};

const LABEL_BTN_SIZES: Record<ButtonSize, string> = {
  xs: "h-6 px-2 gap-1 rounded-[6px]",
  sm: "h-7 px-2.5 gap-1.5 rounded-[7px]",
  md: "h-8 px-3 gap-1.5 rounded-[8px]",
};

const VARIANT_CLASSES: Record<"ghost" | "outline" | "secondary", string> = {
  ghost:
    "bg-transparent hover:bg-accent/70 active:scale-[0.97] focus-visible:border-ring disabled:opacity-45",
  outline:
    "bg-card/80 border border-border/80 hover:bg-accent/60 active:scale-[0.97] focus-visible:border-ring disabled:opacity-45",
  secondary:
    "bg-card border border-border/80 shadow-xs hover:bg-accent/60 active:scale-[0.97] focus-visible:border-ring disabled:opacity-45",
};

const GLYPH_SIZES: Record<ButtonSize, number> = {
  xs: 13,
  sm: 14,
  md: 15,
};

/**
 * GPUI-aligned refresh button whose `refresh` icon spins smoothly for at least half a turn
 * (`400ms`) on every load/click—even when a local query completes in <5ms.
 *
 * Intentionally stays enabled visually while spinning (re-clicks are ignored) so disabled
 * opacity never hides the rotation.
 */
export function RefreshButton(props: RefreshButtonProps) {
  const spinUntil = signal<number | null>(null);
  const nowTick = signal(0);
  let settleTimer: ReturnType<typeof setTimeout> | null = null;
  let wasLoading = false;

  const clearTimer = () => {
    if (settleTimer !== null) {
      clearTimeout(settleTimer);
      settleTimer = null;
    }
  };

  const beginHalfTurn = () => {
    clearTimer();
    const deadline = Date.now() + HALF_TURN_MS;
    spinUntil.set(deadline);
  };

  const scheduleSettle = () => {
    clearTimer();
    const until = spinUntil();
    if (until === null) return;
    const remaining = until - Date.now();
    if (remaining <= 0) {
      spinUntil.set(null);
      return;
    }
    settleTimer = setTimeout(() => {
      settleTimer = null;
      const latest = spinUntil();
      if (latest !== null && Date.now() >= latest) {
        spinUntil.set(null);
      }
      nowTick.update((n) => n + 1);
    }, remaining);
  };

  effect(() => {
    const busy = props.loading;
    if (busy && !wasLoading) {
      beginHalfTurn();
    } else if (!busy && wasLoading) {
      scheduleSettle();
    }
    wasLoading = busy;
  });

  cleanup(clearTimer);

  const spinning = () => {
    void nowTick();
    const until = spinUntil();
    return props.loading || (until !== null && Date.now() < until);
  };

  const size = () => props.size ?? "xs";
  const variant = () => props.variant ?? "ghost";

  return (
    <BaseButton
      disabled={props.disabled}
      accessibilityLabel={props.accessibilityLabel}
      onPress={() => {
        if (spinning() || props.disabled) return;
        beginHalfTurn();
        props.onPress();
        if (!props.loading) {
          scheduleSettle();
        }
      }}
      tooltip={
        props.tooltip ? (
          <BaseTooltip class="rounded-[7px] border border-border/80 bg-popover px-2 py-1 shadow-md">
            <Text class="text-xs text-popover-foreground">{props.tooltip}</Text>
          </BaseTooltip>
        ) : undefined
      }
      class={`flex-row items-center justify-center transition-all duration-120 ${
        props.label ? LABEL_BTN_SIZES[size()] : ICON_BTN_SIZES[size()]
      } ${VARIANT_CLASSES[variant()]} ${props.class ?? ""}`}
      style={{ borderCurve: "continuous" }}
    >
      <Spinner
        icon="refresh"
        size={GLYPH_SIZES[size()]}
        tone={spinning() ? "primary" : "muted-foreground"}
        spinning={spinning()}
      />
      <If when={props.label}>
        {(lbl) => (
          <Text class={size() === "xs" ? "text-xs text-foreground" : "text-[12.5px] text-foreground"}>
            {lbl()}
          </Text>
        )}
      </If>
    </BaseButton>
  );
}
