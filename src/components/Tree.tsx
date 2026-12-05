import { split } from "nsh";
import { Tree as BaseTree, type TreeProps as BaseTreeProps } from "nsh/base";

export interface NavTreeProps extends BaseTreeProps {}

/** Virtualized source-list tree wrapping `nsh/base` Tree with native macOS sidebar pill selection. */
export function NavTree(props: NavTreeProps) {
  const [own, rest] = split(props, ["class", "listClass", "itemClass"]);
  return (
    <BaseTree
      {...rest}
      class={`flex-1 bg-transparent ${own.class ?? ""}`}
      listClass={`py-1.5 ${own.listClass ?? ""}`}
      itemClass={`group h-[27px] flex-row items-center rounded-[6px] mx-2 px-1.5 transition-colors duration-100 hover:bg-sidebar-accent/65 selected:bg-sidebar-accent focus-visible:border focus-visible:border-sidebar-ring disabled:opacity-45 ${
        own.itemClass ?? ""
      }`}
    />
  );
}
