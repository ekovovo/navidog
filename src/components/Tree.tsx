import { split } from "nsh";
import { Tree as BaseTree, type TreeProps as BaseTreeProps } from "nsh/base";

export interface NavTreeProps extends BaseTreeProps {}

/** Virtualized tree wrapping `nsh/base` Tree with macOS sidebar selection & focus styles. */
export function NavTree(props: NavTreeProps) {
  const [own, rest] = split(props, ["class", "listClass", "itemClass"]);
  return (
    <BaseTree
      {...rest}
      class={`flex-1 ${own.class ?? ""}`}
      listClass={`py-1 ${own.listClass ?? ""}`}
      itemClass={`group h-7 flex-row items-center rounded-(--radius) mx-1.5 px-1.5 transition-colors duration-120 hover:bg-sidebar-accent/70 selected:bg-sidebar-accent focus-visible:border focus-visible:border-sidebar-ring disabled:opacity-45 ${
        own.itemClass ?? ""
      }`}
    />
  );
}
