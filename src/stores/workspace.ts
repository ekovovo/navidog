import { signal, Storage } from "nsh";
import type { DockAreaLayout, DockNode } from "nsh/base";
import { animatePanelLayout } from "../theme/motion";

export type WorkspaceTabKind =
  | "objects"
  | "table"
  | "query"
  | "table-designer"
  | "object-designer"
  | "maintenance";

export type ObjectCategoryKind =
  | "table"
  | "view"
  | "function"
  | "procedure"
  | "trigger"
  | "event";

export interface WorkspaceTab {
  id: string;
  kind: WorkspaceTabKind;
  title: string;
  connectionId: string;
  database?: string;
  schema?: string;
  objectName?: string;
  objectKind?: ObjectCategoryKind;
  dirty?: boolean;
  /** Saved `.sql` file name under `profiles/<conn>/<db>[/<schema>]/<name>.sql` for query tabs. */
  savedQueryName?: string | null;
  /** Optional initial or draft SQL for query tabs or object designer tabs. */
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
/** Pinned Navicat-style Objects home tab in the center workspace. */
export const OBJECTS_HOME_TAB_ID = "__objects__";

const WORKSPACE_STORAGE_KEY = "navidog.workspace.v1";

export function createDefaultDockLayout(): DockAreaLayout {
  return {
    center: {
      type: "split",
      id: 1,
      axis: "horizontal",
      children: [{ type: "tabs", id: 2, panels: [OBJECTS_HOME_TAB_ID], activeIndex: 0 }],
    },
  };
}

export const dockLayout = signal<DockAreaLayout>(createDefaultDockLayout());
export const sidebarOpen = signal(true);
export const sidebarSize = signal(244);
export const inspectorOpen = signal(true);
export const inspectorSize = signal(272);
export const tabsById = signal<Record<string, WorkspaceTab>>({});
export const activeTabId = signal<string | null>(OBJECTS_HOME_TAB_ID);
export const activeObjectCategory = signal<ObjectCategoryKind>("table");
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

interface PersistedWorkspace {
  layout: DockAreaLayout;
  tabs: Record<string, WorkspaceTab>;
  activeTabId: string | null;
  activeObjectCategory: ObjectCategoryKind;
  sidebarOpen?: boolean;
  sidebarSize?: number;
  inspectorOpen?: boolean;
  inspectorSize?: number;
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
let workspaceHydrated = false;

/** Debounced persistence of open tabs, query drafts, active tab, sidebar sizes, and center dock layout. */
export function scheduleWorkspacePersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const payload: PersistedWorkspace = {
      layout: dockLayout(),
      tabs: tabsById(),
      activeTabId: activeTabId(),
      activeObjectCategory: activeObjectCategory(),
      sidebarOpen: sidebarOpen(),
      sidebarSize: sidebarSize(),
      inspectorOpen: inspectorOpen(),
      inspectorSize: inspectorSize(),
    };
    void Storage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(payload));
  }, 200);
}

function sanitizeCenterNode(node: DockNode, validIds: Set<string>): DockNode {
  if (node.type === "tabs") {
    const panels = node.panels.filter((id) => id === OBJECTS_HOME_TAB_ID || validIds.has(id));
    const activeIndex = Math.max(0, Math.min(node.activeIndex ?? 0, Math.max(0, panels.length - 1)));
    return { ...node, panels, activeIndex };
  }
  return {
    ...node,
    children: node.children.map((c) => sanitizeCenterNode(c, validIds)),
  };
}

function ensureObjectsTabInCenter(node: DockNode): DockNode {
  const existing = collectPanelIds(node);
  if (existing.includes(OBJECTS_HOME_TAB_ID)) return node;
  if (node.type === "tabs") {
    return { ...node, panels: [OBJECTS_HOME_TAB_ID, ...node.panels], activeIndex: 0 };
  }
  if (node.children.length === 0) {
    return {
      ...node,
      children: [{ type: "tabs", id: 2, panels: [OBJECTS_HOME_TAB_ID], activeIndex: 0 }],
    };
  }
  return {
    ...node,
    children: node.children.map((child, idx) => (idx === 0 ? ensureObjectsTabInCenter(child) : child)),
  };
}

/** Hydrates saved dock layout, open tabs, and active tab on app startup. */
export async function hydrateWorkspace(): Promise<void> {
  if (workspaceHydrated) return;
  workspaceHydrated = true;
  try {
    const raw = await Storage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
    const restoredTabs: Record<string, WorkspaceTab> = {};
    if (parsed.tabs && typeof parsed.tabs === "object") {
      for (const [id, tab] of Object.entries(parsed.tabs)) {
        if (tab && typeof tab === "object" && typeof tab.id === "string" && typeof tab.kind === "string") {
          restoredTabs[id] = { ...tab, dirty: false };
        }
      }
    }
    const validIds = new Set(Object.keys(restoredTabs));
    tabsById.set(restoredTabs);

    if (parsed.layout && parsed.layout.center) {
      const cleanCenter = ensureObjectsTabInCenter(
        sanitizeCenterNode(parsed.layout.center, validIds),
      );
      dockLayout.set({ center: cleanCenter });
      // Migrate legacy left/right dock sizes if present in older storage snapshots
      if (parsed.sidebarOpen === undefined && parsed.layout.left) {
        sidebarOpen.set(parsed.layout.left.open !== false);
        if (typeof parsed.layout.left.size === "number") sidebarSize.set(parsed.layout.left.size);
      }
      if (parsed.inspectorOpen === undefined && parsed.layout.right) {
        inspectorOpen.set(parsed.layout.right.open !== false);
        if (typeof parsed.layout.right.size === "number") inspectorSize.set(parsed.layout.right.size);
      }
    }
    if (typeof parsed.sidebarOpen === "boolean") sidebarOpen.set(parsed.sidebarOpen);
    if (typeof parsed.sidebarSize === "number" && parsed.sidebarSize >= 180) {
      sidebarSize.set(parsed.sidebarSize);
    }
    if (typeof parsed.inspectorOpen === "boolean") inspectorOpen.set(parsed.inspectorOpen);
    if (typeof parsed.inspectorSize === "number" && parsed.inspectorSize >= 200) {
      inspectorSize.set(parsed.inspectorSize);
    }
    if (parsed.activeObjectCategory) {
      activeObjectCategory.set(parsed.activeObjectCategory);
    }
    if (
      parsed.activeTabId &&
      (parsed.activeTabId === OBJECTS_HOME_TAB_ID || validIds.has(parsed.activeTabId))
    ) {
      activeTabId.set(parsed.activeTabId);
    } else {
      activeTabId.set(OBJECTS_HOME_TAB_ID);
    }
  } catch {
    // Keep clean default layout if storage is empty or malformed.
  }
}

export function setDockLayoutPersisted(layout: DockAreaLayout): void {
  dockLayout.set(layout);
  scheduleWorkspacePersist();
}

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
    const activeIndex = Math.max(0, Math.min(node.activeIndex ?? 0, Math.max(0, panels.length - 1)));
    return { ...node, panels, activeIndex };
  }
  const updatedChildren = node.children.map((child) => removePanelFromCenter(child, panelId));
  const nonEmpty = updatedChildren.filter(
    (child) => child.type !== "tabs" || child.panels.length > 0,
  );
  const children = nonEmpty.length > 0 ? nonEmpty : updatedChildren.slice(0, 1);
  if (children.length !== node.children.length) {
    const { sizes: _staleSizes, ...rest } = node;
    return { ...rest, children };
  }
  return {
    ...node,
    children,
  };
}

function collectPanelIds(node: DockNode): string[] {
  if (node.type === "tabs") return node.panels;
  return node.children.flatMap(collectPanelIds);
}

function isPanelActiveInNode(node: DockNode, panelId: string): boolean {
  if (node.type === "tabs") {
    if (node.panels.length === 0) return false;
    const idx = Math.max(0, Math.min(node.activeIndex ?? 0, node.panels.length - 1));
    return node.panels[idx] === panelId;
  }
  return node.children.some((child) => isPanelActiveInNode(child, panelId));
}

/** Returns true if `tabId` is currently visible in any split tab group (or is the active tab). */
export function isWorkspaceTabVisible(tabId: string): boolean {
  if (activeTabId() === tabId) return true;
  return isPanelActiveInNode(dockLayout().center, tabId);
}

/** Focuses the pinned Navicat-style Objects home tab and optionally switches its category. */
export function focusObjectsTab(category?: ObjectCategoryKind): void {
  if (category) activeObjectCategory.set(category);
  dockLayout.update((layout) => {
    const withObjects = ensureObjectsTabInCenter(layout.center);
    const focused = focusExistingPanel(withObjects, OBJECTS_HOME_TAB_ID);
    return { ...layout, center: focused.node };
  });
  activeTabId.set(OBJECTS_HOME_TAB_ID);
  scheduleWorkspacePersist();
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
  scheduleWorkspacePersist();
}

/** Updates fields of an existing workspace tab (no-op if unchanged, preventing reactive churn). */
export function updateWorkspaceTab(tabId: string, patch: Partial<WorkspaceTab>): void {
  let changed = false;
  tabsById.update((map) => {
    const existing = map[tabId];
    if (!existing) return map;
    for (const key of Object.keys(patch) as Array<keyof WorkspaceTab>) {
      if (existing[key] !== patch[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return map;
    return { ...map, [tabId]: { ...existing, ...patch } };
  });
  if (changed) scheduleWorkspacePersist();
}

export function closeWorkspaceTab(tabId: string): void {
  if (tabId === OBJECTS_HOME_TAB_ID) return;
  dockLayout.update((layout) => ({
    ...layout,
    center: ensureObjectsTabInCenter(removePanelFromCenter(layout.center, tabId)),
  }));
  tabsById.update((map) => {
    if (!(tabId in map)) return map;
    const next = { ...map };
    delete next[tabId];
    return next;
  });
  const remaining = collectPanelIds(dockLayout().center);
  if (activeTabId() === tabId) {
    activeTabId.set(remaining.length > 0 ? remaining[remaining.length - 1] : OBJECTS_HOME_TAB_ID);
  }
  scheduleWorkspacePersist();
}

export function closeOtherWorkspaceTabs(keepId: string): void {
  const allIds = collectPanelIds(dockLayout().center);
  for (const id of allIds) {
    if (id !== keepId && id !== OBJECTS_HOME_TAB_ID) {
      closeWorkspaceTab(id);
    }
  }
  dockLayout.update((layout) => ({
    ...layout,
    center: focusExistingPanel(layout.center, keepId).node,
  }));
  activeTabId.set(keepId);
  scheduleWorkspacePersist();
}

export function closeAllWorkspaceTabs(): void {
  const allIds = collectPanelIds(dockLayout().center);
  for (const id of allIds) {
    if (id !== OBJECTS_HOME_TAB_ID) {
      closeWorkspaceTab(id);
    }
  }
  focusObjectsTab();
}

export function duplicateWorkspaceTab(tabId: string): void {
  const src = tabsById()[tabId];
  if (!src) return;
  openWorkspaceTab({
    ...src,
    id: `${src.kind}:${Date.now()}`,
    dirty: false,
  });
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
  scheduleWorkspacePersist();
}

export function isSidebarOpen(): boolean {
  return sidebarOpen();
}

export function isInspectorOpen(): boolean {
  return inspectorOpen();
}

export function setSidebarSize(size: number): void {
  const clamped = Math.max(190, Math.min(440, Math.round(size)));
  if (sidebarSize() === clamped) return;
  sidebarSize.set(clamped);
  scheduleWorkspacePersist();
}

export function setInspectorSize(size: number): void {
  const clamped = Math.max(210, Math.min(460, Math.round(size)));
  if (inspectorSize() === clamped) return;
  inspectorSize.set(clamped);
  scheduleWorkspacePersist();
}

export function toggleSidebar(): void {
  animatePanelLayout();
  sidebarOpen.update((v) => !v);
  scheduleWorkspacePersist();
}

export function toggleInspector(): void {
  animatePanelLayout();
  inspectorOpen.update((v) => !v);
  scheduleWorkspacePersist();
}

export function openInspector(): void {
  if (inspectorOpen()) return;
  animatePanelLayout();
  inspectorOpen.set(true);
  scheduleWorkspacePersist();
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
