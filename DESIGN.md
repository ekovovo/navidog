# Navidog Design System

Navidog pairs Navicat's proven database workbench mental model (navigation tree, multi-tab workspace, data grid, query console, inspector) with an authentic macOS-native visual language calibrated against Apple HIG and macOS 26 Tahoe Liquid Glass.

## Principles

1. **True macOS Material & Vibrancy (Never Paint Over `NSVisualEffectView`).**
   - Setting `backdrop="sidebar"` on `<Window>` has zero visible effect if child roots paint opaque `bg-background` or `bg-sidebar`.
   - Window roots, sidebars, inspectors, settings navigation rails, and popovers use `bg-transparent` combined with native AppKit `macos={{ backdrop: { material, blending, state } }}` (`material: "sidebar"` with `blending: "behindWindow"` for sidebars/inspectors; `material: "titlebar"` with `blending: "withinWindow"` for unified toolbars; `material: "popover"` for command palettes and dialogs).
   - Opaque `bg-background` belongs strictly on the center document canvas (data grids, SQL editors, object tables) so foreground data retains crisp contrast while surrounding chrome inherits desktop tinting.
2. **macOS 26 Tahoe Liquid Glass Toolbar Clusters.**
   - Use a unified `48px` `<WindowTitleBar>` (`controlsOffset: { x: 16, y: 17 }`, which automatically reserves the traffic-light inset—never add manual duplicate left spacers).
   - Group related toolbar actions into continuous-squircle pill capsules (`borderRadius: 16`, `borderCurve: "continuous"`, `glassEffect: "regular"` on macOS, graceful translucent fallback elsewhere).
3. **Zero Redundant Single-Panel Chrome.**
   - Never wrap single-panel sidebars (left Connections navigator, right Inspector) in a `DockArea` dock that forces a redundant single-tab header ("连接" / "信息"). Use a native `<ResizablePanelGroup axis="horizontal">` for the 3-pane split and reserve `DockWorkspace` strictly for the multi-tab/drag-split center document area.
4. **Snug Document Tabs & Continuous Geometry.**
   - Never reserve oversized fixed truncation widths (`max-w-44`) on document tabs that leave awkward empty gaps before the close icon; truncate text cleanly (`formatTabLabel`) with a compact `size-4` close button tucked directly beside the label inside a `34px` tab bar (`26px` tab pill).
   - Use `borderCurve: "continuous"` on cards, pills, dialogs, and toolbar clusters.
5. **Translucent Hairlines & Calibrated Neutrals.**
   - Prefer low-opacity RGBA hairlines (`hairline`: `rgba(0,0,0,0.075)` light / `rgba(255,255,255,0.08)` dark) and translucency-aware washes (`secondary`, `muted`, `accent`, `sidebar-accent`) over heavy opaque hex borders.
   - Spend the primary accent intentionally: active focus rings, primary actions, active tab indicators, source-list selection pills, and active cell rings. Support four macOS accent presets (`Blue`, `Indigo`, `Graphite`, `Emerald`) in light and dark mode.
6. **Calm, Non-Disruptive Loading States (GPUI-Aligned).**
   - Never render horizontal `<Progress>` bars next to inline text labels, and never blank out populated data tables with a centered loading curtain during refresh or pagination.
   - Use `<Spinner />` (12–14px linear rotating `loader-circle` glyph) for inline/toolbar/tree loading states.
   - Every refresh trigger uses `<RefreshButton />`, which spins the `refresh` glyph smoothly for **at least half a revolution (`400ms` at `800ms/turn`)** even on sub-5ms local queries—and never applies `disabled` opacity fade while spinning (guarding re-clicks instead) so the rotation remains crisp and legible.
   - Data tables (`TableViewer`) keep existing rows visible while locking edits (`editable={canEdit && !loading}`) and spinning the bottom-bar `<RefreshButton />`.
7. **Floating Overlay Layer for Virtualized Grid Editors.**
   - In `navidog-data-table`, body cells sit beneath a viewport `hit_layer`. Active inline cell editors MUST render in the `cell_editor_overlay` above `hit_layer` (clipped to the body viewport and positioned at exact cell coordinates) so single-clicking inside an active cell editor repositions the text caret instead of firing `onBlur`.
8. **High-Density Desktop Ergonomics & Local Components.**
   - Default UI text is `12.5–13pt`, labels/metadata `11–12pt`, SQL/grid cells monospace `12pt` with `tabular-nums`. Compact `24pt/28pt/32pt` control heights maximize visible rows.
   - Wrap `nsh/base` controls once under `src/components/`. Feature files stay modular and cohesive (avoid >450-line monoliths).
   - Keyboard-first flows (`Cmd/Ctrl+K` command palette, `Cmd/Ctrl+P` quick switcher, `Cmd/Ctrl+S` save query/changes) and quiet brand identity (`NavidogMark` only in welcome, empty states, About, and app icon).

## Semantic Tokens (`src/theme/theme.json`)

- **Surfaces**: `background`, `card`, `popover`, `sidebar`, `surface-subtle`, `surface-elevated`, `muted`
- **Text**: `foreground`, `muted-foreground`, `card-foreground`, `popover-foreground`, `sidebar-foreground`, `null-text`
- **Interactive**: `primary`, `primary-foreground`, `secondary`, `secondary-foreground`, `accent`, `accent-foreground`, `ring`, `input`
- **Borders**: `border`, `sidebar-border`, `hairline`
- **Status & Database semantics**: `destructive`, `success`, `warning`, `info`, `dirty`, `inserted`, `deleted`, `pk-badge`, `fk-badge`, `selection`, `selection-border`
- **Radius**: `--radius: 6px` (compact macOS control radius; containers use `8px–12px`, toolbar clusters use `16px` / `rounded-full`).

## Motion Tokens

- **Micro-interaction (`fast`)**: `120ms` ease-out — hover washes, button press scale (`0.98`), icon chevron rotation, focus ring transition.
- **Overlay & popover (`normal`)**: `160ms` ease-out — Dialog, Popover, Command palette, ContextMenu, and Sheet entrance/exit.
- **Panel & layout (`panel`)**: `180ms` ease-out — Sidebar / Inspector collapse-expand and filter wizard disclosure via `LayoutAnimation`.
- **Linear spinner cycle**: `800ms` full turn (`400ms` minimum half-turn guarantee on `<RefreshButton />`).
- **Reduced motion**: When `reduceMotion()` is true, all transitions and spin loops collapse cleanly without losing functional state.

## Motion Inventory

Every screen's state transitions are verified in both light and dark appearance:

- **AppShell & TitleBar**:
  - Liquid Glass pill cluster hover/active wash (`120ms`).
  - Sidebar (`Cmd+1`) & Inspector (`Cmd+2`) split-pane toggle (`180ms`).
  - Tab active highlight and snug close button hover (`120ms`).
- **Command Palette (`Cmd+K`) & Quick Switcher (`Cmd+P`)**:
  - Native `material: "popover"` backdrop + dialog fade/scale (`160ms`).
  - Active row highlight tracking arrow navigation (`120ms`).
- **Navigator Tree & Object List**:
  - Disclosure chevron rotation `0deg -> 90deg` on expand/collapse (`120ms`).
  - Inline `<Spinner />` on connecting/loading tree nodes; `<RefreshButton />` in footer & toolbar.
- **Connection Wizard & Settings**:
  - Two-step New Connection flow (Database Engine Picker → Engine Form) with Back/Next navigation.
  - Native translucent Settings sidebar (`material: "sidebar"`) + theme/accent swatch feedback (`120ms`).
- **Table Viewer (`DataGrid`) & Filter Bar**:
  - Rows remain visible during reload/pagination while bottom-bar `<RefreshButton />` spins ≥ half a turn.
  - Floating inline cell editor overlay above `hit_layer` preserves caret clicks without closing.
  - Filter Wizard drawer & Value Inspector side sheet (`160ms–180ms`).
- **SQL Query Workbench**:
  - Run / Cancel state toggle with `<Spinner />`, Save (`Cmd+S`) to local `.sql` profile files, and result tab badges (`120ms`).
- **Object Designers & Maintenance**:
  - Unsaved dirty dot in tab header (`120ms`), `<RefreshButton />` reload, live SQL diff preview, and maintenance output log.
