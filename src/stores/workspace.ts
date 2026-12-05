import { signal } from "nsh";
import type { DockAreaLayout, DockNode } from "nsh/base";
import { animatePanelLayout } from "../theme/motion";

export type WorkspaceTabKind =
  | "objects"
  | "table"
  | "query"
  | "table-designer"
  | "object-designer"
  | "maintenance";

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  connectionId: string;
  database?: string;
  schema?: string;
  objectName?: string;
  objectKind?: "table" | "view" | "function" | "procedure" | "trigger" | "event";
  dirty?: boolean;
  /** Optional initial SQL for query tabs or object designer tabs. */
  initialSql?: string;
}

export interface InspectorTarget {
  connectionId: string;
  dialect?: string;
  host?: string;
  serverVersion?: string;
  database?: string;
  schema?: string;
  objectName?: string;
  objectKind?: string;
  rowCount?: number;
  engine?: string;
  collation?: string;
  comment?: string;
  ddl?: string;
  columns?: Array<{
    name: string;
    dataType: string;
    nullable: boolean;
    primaryKey: boolean;
    defaultValue?: string | null;
    comment?: string | null;
  }>;
}

export interface StatusInfo {
  connectionLabel?: string;
  connected?: boolean;
  rowCount?: number;
  elapsedMs?: number;
  pendingChanges?: number;
  message?: string;
}

export const NAVIGATOR_PANEL_ID = "__navigator__";
export const INSPECTOR_PANEL_ID = "__inspector__";

export function createDefaultDockLayout(): DockAreaLayout {
  return {
    center: {
      type: "split",
      id: 1,
      axis: "horizontal",
      children: [{ type: "tabs", id: 2, panels: [], activeIndex: 0 }],
    },
    left: {
      layout: { type: "tabs", id: 10, panels: [NAVIGATOR_PANEL_ID], activeIndex: 0 },
      size: 256,
      open: true,
      collapsible: true,
    },
    right: {
      layout: { type: "tabs", id: 20, panels: [INSPECTOR_PANEL_ID], activeIndex: 0 },
      size: 290,
      open: true,
      collapsible: true,
    },
  };
}

export const dockLayout = signal<DockAreaLayout>(createDefaultDockLayout());
export const tabsById = signal<Record<string, WorkspaceTab>>({});
export const activeTabId = signal<string | null>(null);
export const inspectorTarget = signal<InspectorTarget | null>(null);
export const statusInfo = signal<StatusInfo>({});

// Global overlays & dialogs
export const settingsOpen = signal(false);
export const settingsInitialTab = signal<"general" | "editor" | "security" | "updates" | "about">("general");
export const commandPaletteOpen = signal(false);
export const quickOpenOpen = signal(false);
export const connectionDialogState = signal<{ open: boolean; editId?: string | null }>({
  open: false,
  editId: null,
});

function insertPanelIntoCenter(node: DockNode, panelId: string): { node: DockNode; inserted: boolean } {
  if (node.type === "tabs") {
    const existing = node.panels.indexOf(panelId);
    if (existing >= 0) {
      return { node: { ...node, activeIndex: existing }, inserted: true };
    }
    const nextPanels = [...node.panels, panelId];
    return {
      node: { ...node, panels: nextPanels, activeIndex: nextPanels.length - 1 },
      inserted: true,
    };
  }
  let inserted = false;
  const children = node.children.map((child) => {
    if (inserted) return child;
    const res = insertPanelIntoCenter(child, panelId);
    if (res.inserted) inserted = true;
    return res.node;
  });
  if (!inserted) {
    children.push({ type: "tabs", panels: [panelId], activeIndex: 0 });
    inserted = true;
  }
  return { node: { ...node, children }, inserted };
}

function focusExistingPanel(node: DockNode, panelId: string): { node: DockNode; found: boolean } {
  if (node.type === "tabs") {
    const idx = node.panels.indexOf(panelId);
    if (idx >= 0) {
      return { node: { ...node, activeIndex: idx }, found: true };
    }
    return { node, found: false };
  }
  let found = false;
  const children = node.children.map((child) => {
    if (found) return child;
    const res = focusExistingPanel(child, panelId);
    if (res.found) found = true;
    return res.node;
  });
  return { node: { ...node, children }, found };
}

function removePanelFromCenter(node: DockNode, panelId: string): DockNode {
  if (node.type === "tabs") {
    const idx = node.panels.indexOf(panelId);
    if (idx < 0) return node;
    const panels = node.panels.filter((id) => id !== panelId);
    const activeIndex = Math.max(0, Math.min(node.activeIndex ?? 0, panels.length - 1));
    return { ...node, panels, activeIndex };
  }
  return {
    ...node,
    children: node.children.map((child) => removePanelFromCenter(child, panelId)),
  };
}

function collectPanelIds(node: DockNode): string[] {
  if (node.type === "tabs") return node.panels;
  return node.children.flatMap(collectPanelIds);
}

/** Opens a workspace tab (focuses if a tab with the same id already exists). */
export function openWorkspaceTab(tab: WorkspaceTab): void {
  tabsById.update((map) => ({ ...map, [tab.id]: tab }));
  dockLayout.update((layout) => {
    const focused = focusExistingPanel(layout.center, tab.id);
    if (focused.found) {
      return { ...layout, center: focused.node };
    }
    const inserted = insertPanelIntoCenter(layout.center, tab.id);
    return { ...layout, center: inserted.node };
  });
  activeTabId.set(tab.id);
}

export function updateWorkspaceTab(tabId: string, patch: Partial<WorkspaceTab>): void {
  tabsById.update((map) => {
    const existing = map[tabId];
    if (!existing) return map;
    return { ...map, [tabId]: { ...existing, ...patch } };
  });
}

export function closeWorkspaceTab(tabId: string): void {
  dockLayout.update((layout) => ({
    ...layout,
    center: removePanelFromCenter(layout.center, tabId),
  }));
  tabsById.update((map) => {
    const next = { ...map };
    delete next[tabId];
    return next;
  });
  const remaining = collectPanelIds(dockLayout().center);
  if (activeTabId() === tabId) {
    activeTabId.set(remaining.length > 0 ? remaining[remaining.length - 1] : null);
  }
}

export function cycleWorkspaceTab(delta: 1 | -1): void {
  const ids = collectPanelIds(dockLayout().center);
  if (ids.length <= 1) return;
  const current = activeTabId();
  const idx = current ? ids.indexOf(current) : 0;
  const nextIdx = (idx + delta + ids.length) % ids.length;
  const nextId = ids[nextIdx];
  dockLayout.update((layout) => ({
    ...layout,
    center: focusExistingPanel(layout.center, nextId).node,
  }));
  activeTabId.set(nextId);
}

export function isSidebarOpen(): boolean {
  return dockLayout().left?.open !== false;
}

export function isInspectorOpen(): boolean {
  return dockLayout().right?.open !== false;
}

export function toggleSidebar(): void {
  animatePanelLayout();
  dockLayout.update((layout) => ({
    ...layout,
    left: {
      ...(layout.left ?? {
        layout: { type: "tabs", id: 10, panels: [NAVIGATOR_PANEL_ID], activeIndex: 0 },
        size: 256,
        collapsible: true,
      }),
      open: layout.left?.open === false,
    },
  }));
}

export function toggleInspector(): void {
  animatePanelLayout();
  dockLayout.update((layout) => ({
    ...layout,
    right: {
      ...(layout.right ?? {
        layout: { type: "tabs", id: 20, panels: [INSPECTOR_PANEL_ID], activeIndex: 0 },
        size: 290,
        collapsible: true,
      }),
      open: layout.right?.open === false,
    },
  }));
}

export function openSettings(tab: "general" | "editor" | "security" | "updates" | "about" = "general"): void {
  settingsInitialTab.set(tab);
  settingsOpen.set(true);
}

export function openNewConnectionDialog(): void {
  connectionDialogState.set({ open: true, editId: null });
}

export function openEditConnectionDialog(id: string): void {
  connectionDialogState.set({ open: true, editId: id });
}

export function closeConnectionDialog(): void {
  connectionDialogState.set({ open: false, editId: null });
}
