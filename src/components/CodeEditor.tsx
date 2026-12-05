import { split } from "nsh";
import { Editor as BaseEditor, type EditorProps as BaseEditorProps } from "nsh/base";

export interface CodeEditorProps extends BaseEditorProps {}

/** Styled SQL / DDL code editor wrapping `nsh/base` Editor. */
export function CodeEditor(props: CodeEditorProps) {
  const [own, rest] = split(props, ["class", "classes", "fontSize", "lineHeight"]);
  return (
    <BaseEditor
      {...rest}
      fontSize={own.fontSize ?? 12}
      lineHeight={own.lineHeight ?? 19}
      class={`flex-1 bg-background ${own.class ?? ""}`}
      classes={{
        gutter: "bg-surface-subtle border-r border-hairline text-muted-foreground",
        activeLine: "bg-accent/35",
        selection: "bg-selection",
        ...own.classes,
      }}
    />
  );
}
