import { split } from "nsh";
import { DockArea as BaseDockArea, type DockAreaProps as BaseDockAreaProps } from "nsh/base";

export interface DockWorkspaceProps extends BaseDockAreaProps {}

/** Styled free-docking/splitting workspace wrapping `nsh/base` DockArea. */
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
      tabBarClass={`h-8 flex-row items-center border-b border-border bg-surface-subtle px-1 gap-0.5 ${
        own.tabBarClass ?? ""
      }`}
      tabClass={`group h-6.5 flex-row items-center gap-1.5 rounded-[5px] px-2.5 transition-colors duration-120 hover:bg-accent/70 selected:bg-background selected:border selected:border-border/80 ${
        own.tabClass ?? ""
      }`}
      contentClass={`flex-1 bg-background ${own.contentClass ?? ""}`}
      dropIndicatorClass={`rounded-(--radius) border-2 border-primary bg-primary/10 ${
        own.dropIndicatorClass ?? ""
      }`}
      handleClass={`bg-border hover:bg-primary/60 active:bg-primary transition-colors duration-120 ${
        own.handleClass ?? ""
      }`}
      dockClass={`bg-sidebar ${own.dockClass ?? ""}`}
    />
  );
}
