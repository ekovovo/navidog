import { Scroll, Text, View } from "nsh";
import { t } from "nsh/i18n";
import { Button, CodeEditor, DrawerSheet, ModalDialog, Tabs } from "../../components";

export interface TableDialogsProps {
  previewOpen: boolean;
  onClosePreview: () => void;
  previewSqlLines: string[];
  applying: boolean;
  onApplyStaged: () => void;
  drawerTitle: string;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  drawerFormat: "text" | "json" | "hex";
  onChangeDrawerFormat: (fmt: "text" | "json" | "hex") => void;
  drawerText: string;
  onChangeDrawerText: (val: string) => void;
  canEdit: boolean;
  onSetDrawerNull: () => void;
  onSaveDrawer: () => void;
}

/** Staged SQL Preview modal and rich Cell Value Drawer (Text / JSON / Hex) for TableViewer. */
export function TableDialogs(props: TableDialogsProps) {
  return (
    <>
      <ModalDialog
        open={props.previewOpen}
        onClose={props.onClosePreview}
        title={t("grid.preview_changes_title")}
        size="lg"
        footer={
          <View class="flex-row items-center justify-end gap-2">
            <Button variant="ghost" label={t("common.cancel")} onPress={props.onClosePreview} />
            <Button
              variant="primary"
              busy={props.applying}
              label={t("grid.apply_changes")}
              onPress={props.onApplyStaged}
            />
          </View>
        }
      >
        <View class="h-72 overflow-hidden rounded-md border border-border">
          <CodeEditor
            value={
              props.previewSqlLines.length > 0
                ? props.previewSqlLines.map((s) => s.replace(/;+\s*$/, "")).join(";\n\n") + ";"
                : ""
            }
            language="sql"
            readOnly
          />
        </View>
      </ModalDialog>

      <DrawerSheet open={props.drawerOpen} onClose={props.onCloseDrawer} title={props.drawerTitle}>
        <View class="flex-1 gap-3">
          <Tabs
            value={props.drawerFormat}
            items={[
              { id: "text", label: t("grid.value_format_text") },
              { id: "json", label: t("grid.value_format_json") },
              { id: "hex", label: t("grid.value_format_hex") },
            ]}
            onChange={(fmt) => props.onChangeDrawerFormat(fmt as "text" | "json" | "hex")}
          />

          <View class="flex-1 overflow-hidden rounded-md border border-border">
            <If when={props.drawerFormat === "hex"}>
              <Scroll class="flex-1 bg-surface-subtle p-3">
                <Text class="font-mono text-xs leading-5 text-foreground">{props.drawerText}</Text>
              </Scroll>
            </If>
            <If when={props.drawerFormat !== "hex"}>
              <CodeEditor
                value={props.drawerText}
                language={props.drawerFormat === "json" ? "json" : "plain"}
                readOnly={!props.canEdit}
                onChange={({ value }) => props.onChangeDrawerText(value)}
              />
            </If>
          </View>

          <If when={props.canEdit && props.drawerFormat !== "hex"}>
            <View class="flex-row items-center justify-between">
              <Button size="sm" variant="ghost" label={t("grid.set_null")} onPress={props.onSetDrawerNull} />
              <View class="flex-row items-center gap-2">
                <Button size="sm" variant="ghost" label={t("common.cancel")} onPress={props.onCloseDrawer} />
                <Button size="sm" variant="primary" label={t("common.apply")} onPress={props.onSaveDrawer} />
              </View>
            </View>
          </If>
        </View>
      </DrawerSheet>
    </>
  );
}
