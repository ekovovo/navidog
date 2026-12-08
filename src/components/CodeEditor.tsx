import { signal, split } from "nsh";
import {
  Editor as BaseEditor,
  type EditorDecoration,
  type EditorProps as BaseEditorProps,
} from "nsh/base";
import { createSqlHighlighter } from "../lib/sqlHighlight";

export interface CodeEditorProps extends BaseEditorProps {}

/**
 * Styled SQL / DDL code editor wrapping `nsh/base` Editor.
 *
 * For `language="sql"`, applies deterministic synchronous SQL token decorations
 * (`highlighting={false}`) so syntax coloring never flickers or fails to attach
 * on freshly opened / empty query tabs.
 */
export function CodeEditor(props: CodeEditorProps) {
  const [own, rest] = split(props, [
    "class",
    "classes",
    "fontSize",
    "lineHeight",
    "decorations",
    "highlighting",
    "onChange",
  ]);

  const localText = signal(props.value === undefined ? (props.defaultValue ?? "") : "");
  const isSql = () => (props.language ?? "").toLowerCase() === "sql";
  const highlightSql = createSqlHighlighter();

  const effectiveText = () => (props.value !== undefined ? (props.value ?? "") : localText());

  const mergedDecorations = (): EditorDecoration[] | undefined => {
    const extra = own.decorations ?? [];
    if (!isSql() || own.highlighting === false) {
      return extra.length > 0 ? extra : undefined;
    }
    const sqlTokens = highlightSql(effectiveText());
    return extra.length > 0 ? [...sqlTokens, ...extra] : sqlTokens;
  };

  return (
    <BaseEditor
      {...rest}
      highlighting={isSql() ? false : own.highlighting}
      decorations={mergedDecorations()}
      onChange={(ev) => {
        if (props.value === undefined) {
          localText.set(ev.value);
        }
        own.onChange?.(ev);
      }}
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
