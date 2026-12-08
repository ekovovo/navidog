import { split } from "nsh";
import { DockArea as BaseDockArea, type DockAreaProps as BaseDockAreaProps } from "nsh/base";

export interface DockWorkspaceProps extends BaseDockAreaProps {}

/** Styled macOS center document workspace wrapping `nsh/base` DockArea. */
export function DockWorkspace(props: DockWorkspaceProps) {
  const [own, rest] = split(props, [
    "class",
    "groupClass",
    "tabBarClass",
    "tabClass",
    "contentClass",
    "dropIndicatorClass",
    "handleClass",
    "dockClass",
    "compact",
  ]);
  return (
    <BaseDockArea
      {...rest}
      // Keep the desktop center DockArea out of mobile compact mode (<600pt):
      // switching between compact_view and regular_view during startup/resize
      // reparents renderPanel holders and drops press events on macOS.
      compact={own.compact ?? false}
      class={`flex-1 bg-background ${own.class ?? ""}`}
      groupClass={`flex-1 bg-background ${own.groupClass ?? ""}`}
      tabBarClass={`h-[34px] flex-row items-center border-b border-hairline bg-surface-subtle/80 px-2 gap-1 ${
        own.tabBarClass ?? ""
      }`}
      tabClass={`group h-[26px] flex-row items-center rounded-[6px] px-2 transition-all duration-120 hover:bg-accent/70 selected:bg-card selected:border selected:border-border/80 selected:shadow-xs ${
        own.tabClass ?? ""
      }`}
      contentClass={`flex-1 bg-background ${own.contentClass ?? ""}`}
      dropIndicatorClass={`rounded-[8px] border-2 border-primary bg-primary/10 ${
        own.dropIndicatorClass ?? ""
      }`}
      handleClass={`w-px bg-hairline hover:bg-primary/50 active:bg-primary transition-colors duration-120 ${
        own.handleClass ?? ""
      }`}
      dockClass={`bg-transparent ${own.dockClass ?? ""}`}
    />
  );
}
