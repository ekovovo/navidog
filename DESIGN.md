# Navidog Design System

Navidog pairs Navicat's proven database workbench mental model (navigation tree, multi-tab workspace, data grid, query console, inspector) with a restrained, macOS-native visual language inspired by `noop`, `haiku`, and `pipi`.

## Principles

1. **Restrained near-monochrome chrome.** Surfaces rely on subtle neutral elevation steps and hairline dividers (`border-border`), keeping visual noise low during long sessions.
2. **One accent, spent intentionally.** Primary accent marks active focus rings, primary actions, active tab indicators, and selection borders. Users can select from four calibrated macOS accent presets (`Blue`, `Indigo`, `Graphite`, `Emerald`) in light and dark appearance.
3. **High-density desktop ergonomics.** Default UI text is `13pt` (`text-sm`), labels and metadata are `11pt-12pt` (`text-xs`), and SQL/grid cells use monospace `12pt` with `tabular-nums`. Compact 24pt/28pt/32pt control heights prevent wasted vertical space.
4. **Local `src/components/` layer.** Every `nsh/base` control is wrapped once under `src/components/` (shadcn-style) with Tailwind token classes, consistent variants, keyboard accessibility, and motion. Feature code never imports raw `nsh/base` controls or raw hex colors.
5. **Keyboard-first by default.** Every core flow is reachable via `Cmd/Ctrl+K` (command palette), `Cmd/Ctrl+P` (quick object switcher), direct shortcuts, and predictable Tab/arrow/Escape focus chains.
6. **Quiet brand identity.** A minimal geometric Navidog line-art mark appears only in welcome, empty states, About, and the app icon; active work areas remain distraction-free.

## Semantic Tokens (`src/theme/theme.json`)

- **Surfaces**: `background`, `card`, `popover`, `sidebar`, `surface-subtle`, `surface-elevated`, `muted`
- **Text**: `foreground`, `muted-foreground`, `card-foreground`, `popover-foreground`, `sidebar-foreground`, `null-text`
- **Interactive**: `primary`, `primary-foreground`, `secondary`, `secondary-foreground`, `accent`, `accent-foreground`, `ring`, `input`
- **Borders**: `border`, `sidebar-border`, `hairline`
- **Status & Database semantics**: `destructive`, `success`, `warning`, `info`, `dirty`, `inserted`, `deleted`, `pk-badge`, `fk-badge`, `selection`, `selection-border`
- **Radius**: `--radius: 6px` (compact macOS control radius; containers use `8px-10px`, pills use `rounded-full`).

## Motion Tokens

- **Micro-interaction (`fast`)**: `120ms` ease-out — hover washes, button press scale (`0.98`), icon chevron rotation, focus ring transition.
- **Overlay & popover (`normal`)**: `160ms` ease-out — Dialog, Popover, Command palette, ContextMenu, and Sheet entrance/exit.
- **Panel & layout (`panel`)**: `180ms` ease-out — Sidebar / Inspector collapse-expand and filter wizard disclosure via `LayoutAnimation`.
- **Reduced motion**: When `reduceMotion()` is true, all transitions collapse to instant state switches (`0ms`) without skipping visual state updates.

## Motion Inventory

Every screen's state transitions are listed below and verified in both light and dark appearance:

- **AppShell & TitleBar**:
  - Toolbar icon hover/active wash (`120ms`, `hover:bg-accent active:scale-[0.97]`).
  - Sidebar (`Cmd+1`) & Inspector (`Cmd+2`) toggle (`180ms`, `LayoutAnimation`).
  - Tab active indicator and close button reveal (`120ms`, opacity + background transition).
- **Command Palette (`Cmd+K`) & Quick Switcher (`Cmd+P`)**:
  - Dialog scrim fade and panel scale-in from `0.97 -> 1.0` (`160ms`).
  - Active row highlight tracking arrow navigation (`120ms`, background color).
- **Navigator Tree & Object List**:
  - Disclosure chevron rotation `0deg -> 90deg` on expand/collapse (`120ms`).
  - Connection status dot pulse while connecting (`600ms` gentle opacity, static under reduced motion).
  - Row hover and active selection wash (`120ms`).
- **Connection Dialog & Settings**:
  - Tab switch indicator & panel swap (`120ms`).
  - Test connection spinner & status banner reveal (`160ms`, `LayoutAnimation`).
  - Theme/accent swatch active ring feedback (`120ms`).
- **Table Viewer (`DataGrid`) & Filter Bar**:
  - Filter Wizard drawer expand/collapse (`180ms`, `LayoutAnimation`).
  - Staged changes footer bar slide-in/out when dirty count transitions `0 <-> >0` (`160ms`, `LayoutAnimation`).
  - Value Inspector side sheet open/close (`160ms`).
- **SQL Query Workbench**:
  - Run button state swap (Run -> Cancel spinner) and result tab badge update (`120ms`).
  - Result pane / EXPLAIN pane split reveal (`160ms`).
- **Object Designers & Maintenance**:
  - Unsaved dirty badge appearance in tab header (`120ms`).
  - Live SQL preview diff pane toggle (`160ms`).
  - Maintenance execution log line append & completion status badge (`120ms`).
