import { split } from "nsh";
import { DockArea as BaseDockArea, type DockAreaProps as BaseDockAreaProps } from "nsh/base";

export interface DockWorkspaceProps extends BaseDockAreaProps {}

/** Styled macOS free-docking/splitting workspace wrapping `nsh/base` DockArea. */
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
  ]);
  return (
    <BaseDockArea
      {...rest}
      class={`flex-1 bg-background ${own.class ?? ""}`}
      groupClass={`flex-1 bg-background ${own.groupClass ?? ""}`}
      tabBarClass={`h-9 flex-row items-center border-b border-hairline bg-surface-subtle/90 px-2 gap-1 ${
        own.tabBarClass ?? ""
      }`}
      tabClass={`group h-7 flex-row items-center gap-1.5 rounded-[7px] px-2.5 transition-all duration-120 hover:bg-accent/60 selected:bg-card selected:shadow-xs selected:border selected:border-border/70 ${
        own.tabClass ?? ""
      }`}
      contentClass={`flex-1 bg-background ${own.contentClass ?? ""}`}
      dropIndicatorClass={`rounded-[8px] border-2 border-primary bg-primary/10 ${
        own.dropIndicatorClass ?? ""
      }`}
      handleClass={`bg-hairline hover:bg-primary/50 active:bg-primary transition-colors duration-120 ${
        own.handleClass ?? ""
      }`}
      dockClass={`bg-sidebar ${own.dockClass ?? ""}`}
    />
  );
}
