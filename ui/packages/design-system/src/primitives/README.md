# Design System Primitives

## Overview
All 26 foundational, StyleX-styled, accessible React UI primitives for `@zenvora/design-system`, covering layout chrome, inputs/dropdowns, dialogs/popovers, feedback states, icons/branding, and virtualized/paginated data tables.

## Interface
### Feedback, Status & Chrome
- `[Banner.tsx:Banner]` (`BannerProps`, `BannerTone`: `'info' | 'warn' | 'demo' | 'crit'`) — Inline alert/status banner (`role="alert"` for `'crit'`, else `'status'`) with optional `title`, `actions`, and `onDismiss`.
- `[ErrorPanel.tsx:ErrorPanel]` (`ErrorPanelProps`, `ErrorPanelErrorLike`, `ErrorCause`: `'network' | 'permission' | 'not_found' | 'server' | 'unknown'`) — Error alert panel classifying HTTP status/messages (`401`/`403` -> `'permission'`, `404` -> `'not_found'`, `>=500` -> `'server'`, `TypeError`/status `0`/fetch failure -> `'network'`), showing request ID, optional retry, and clipboard diagnostics export.
- `[FreshnessBadge.tsx:FreshnessBadge]` (`FreshnessBadgeProps`) & `[FreshnessBadge.tsx:formatRelativeTime]` — Relative timestamp badge switching between `Unavailable` (`hasError`), `Live` (`streamConnected`), stale warning (`ageMs > staleAfterMs`, default `30_000` ms), and neutral relative time.
- `[Skeleton.tsx:SkeletonBlock]`, `[Skeleton.tsx:ChartSkeleton]`, `[Skeleton.tsx:TableSkeleton]`, `[Skeleton.tsx:CardListSkeleton]`, `[Skeleton.tsx:ViewSkeleton]` — Shimmering loading placeholders with `prefers-reduced-motion` fallback.
- `[StatusPill.tsx:StatusPill]` (`StatusPillProps`, `StatusPillTone`, `StatusKind`, `STATUS_CONFIG`) — Status pill mapping `healthy | warning | critical | unknown | muted | not_reporting` to tone, icon, and label (note: `pulse` prop is accepted but currently unused as `_pulse`).
- `[Toast.tsx:ToastRegion]` (`ToastRegionProps`, `ToastItem`, `ToastTone`: `'ok' | 'warn' | 'crit' | 'info'`) — Fixed bottom-right polite live region with auto-dismiss timers for `durationMs > 0`.
- `[PageHeader.tsx:PageHeader]` (`PageHeaderProps`) — View header with title, description, optional in-context quick-help icon button, `secondaryControls`, `primaryAction`, and help link/button (`helpTo` renders `#<helpTo>`).
- `[TechnicalDetails.tsx:TechnicalDetails]` (`TechnicalDetailsProps`) — Collapsible disclosure button (`aria-expanded`) toggling a monospace `role="region"` panel.

### Branding, Icons & Illustrations
- `[BrandLogo.tsx:BrandLogo]` (`BrandLogoProps`) — Renders an `<img>` for validated base64 raster data URIs (`SAFE_RASTER_DATA_URI`: `png|jpeg|jpg|webp|gif|avif`), otherwise falls back to `ZenvoraLogo` (`compact` prop is accepted but currently unused as `_compact`).
- `[ZenvoraLogo.tsx:ZenvoraLogo]` (`ZenvoraLogoProps`) — Inline SVG Zenvora brand mark (`data-testid="zenvora-logo"`) with unique gradient ID via `useId()`.
- `[Icon.tsx:Icon]` (`IconProps`, `IconName`) — Inline SVG icon renderer (`size`: `14 | 16 | 18 | 20 | 24`) covering 26 named icons (`metrics`, `hosts`, `logs`, `alerts`, `incidents`, `topology`, `admin`, `search`, `tenant`, `user`, `sun`, `moon`, `monitor`, `chevronLeft`, `chevronRight`, `chevronDown`, `menu`, `close`, `check`, `shield`, `key`, `help`, `bell`, `dashboard`, `report`, `info`).
- `[EmptyIllustration.tsx:EmptyIllustration]` (`EmptyIllustrationProps`, `EmptyIllustrationKind`: `'no-data' | 'no-results' | 'no-alerts' | 'no-hosts' | 'error'`) — Decorative `120x80` viewBox SVG illustration (`aria-hidden="true"`).

### Controls, Navigation & Overlays
- `[Controls.tsx:Card]`, `[Controls.tsx:Button]` (`variant`: `'primary' | 'secondary' | 'danger'`, `size`: `'sm' | 'md'`), `[Controls.tsx:Input]`, `[Controls.tsx:Select]` (alias over `Dropdown`), `[Controls.tsx:Badge]` (`tone`: `'ok' | 'warn' | 'crit' | 'neutral'`), `[Controls.tsx:TableRegion]`, `[Controls.tsx:EmptyState]` (`EmptyStateProps`) — Core primitive controls and simple/rich empty-state card.
- `[IconButton.tsx:IconButton]` (`IconButtonProps`) — Square icon-only button requiring `aria-label`, defaulting `title` to `aria-label`, `variant`: `'ghost' | 'secondary' | 'danger'`, `size`: `'sm' | 'md'`.
- `[Dropdown.tsx:Dropdown]` (`DropdownProps`, `DropdownOption`, `DropdownChangeEvent`) — Accessible custom combobox/listbox (`role="combobox"`, `createPortal` into closest `dialog`, `[data-theme]`, or `document.body`) parsing either `options` or JSX `<option>`/`<optgroup>` children, with keyboard navigation and 500ms typeahead.
- `[FilterBar.tsx:FilterBar]` (`FilterBarProps`) — Flex-wrapped `role="region"` filter container with optional trailing `actions` slot.
- `[Tabs.tsx:Tabs]` (`TabsProps`, `TabItem`) — WAI-ARIA `tablist` supporting roving focus, `ArrowLeft`/`ArrowRight`/`Home`/`End`, disabled skipping, and optional count pills.
- `[Stepper.tsx:Stepper]` (`StepperProps`, `StepperStep`) — Ordered step indicator (`<nav><ol>`) marking completed steps with a check icon and active step with `aria-current="step"`.
- `[Tooltip.tsx:Tooltip]` (`TooltipProps`) — Hover/focus/Escape-dismissed tooltip (`placement`: `'top' | 'bottom'`) wired via `aria-describedby`.
- `[Dialog.tsx:Modal]` (`ModalProps`) & `[Dialog.tsx:Drawer]` (`DrawerProps`) — Native `<dialog>` top-layer wrappers (`useTopLayerDialog`, `closedby="any"`) with `showModal()`/`show()`, focus restoration, and manual Tab focus-trapping for non-blocking `Drawer` (`blocking={false}`).
- `[Popover.tsx:PopoverMenu]` (`PopoverMenuProps`, `PopoverMenuItem`) — Portaled menu (`role="menu"`) with viewport collision placement (`align`: `'left' | 'right'`), `popoverTarget` attribute, and Arrow/Home/End/Escape/Tab keyboard handling.
- `[CommandPalette.tsx:CommandPalette]` (`CommandPaletteProps`, `CommandItem`) — Native `<dialog>` searchable command combobox filtering across `label`, `subtitle`, `group`, and `keywords`, with Arrow/Enter/Escape navigation.

### Data Visualization & Tables
- `[Sparkline.tsx:Sparkline]` (`SparklineProps`, `SparklineTone`: `'accent' | 'ok' | 'warn' | 'crit' | 'secondary'`) — Inline SVG sparkline with linear gradient area fill (`data-testid="sparkline"`).
- `[KpiSparkCard.tsx:KpiSparkCard]` (`KpiSparkCardProps`, alias `KpiCard`, `KpiCardProps`) — KPI metric card displaying icon, label, tabular-nums value, unit, optional delta badge, subtitle, and optional `Sparkline`.
- `[VirtualTable.tsx:VirtualTable]` (`VirtualTableProps`, `VirtualTableColumn`) — Fixed-row-height windowed grid (`role="grid"`) with sticky header, top/bottom spacer rows, overscan (default `6`), and keyboard navigation (`ArrowUp`/`ArrowDown`/`PageUp`/`PageDown`/`Home`/`End`/`Enter`/`Space`).
- `[DataTable.tsx:DataTable]` (`DataTableProps`, `DataTablePage`) & `[DataTable.tsx:paginateArray]` — Full-featured `@tanstack/react-table` + `@tanstack/react-query` (`useInfiniteQuery`) + `@tanstack/react-virtual` table supporting controlled or managed infinite query modes, sorting, column visibility, row selection, compact/comfortable density, auto-virtualization (`> 200` rows), IntersectionObserver pagination sentinel, and fallback `QueryClientProvider`.

## Invariants
- `[BrandLogo.tsx:SAFE_RASTER_DATA_URI]` — Only base64 raster data URIs (`png`, `jpeg`, `jpg`, `webp`, `gif`, `avif`) are rendered in `<img>`; SVG/HTTP/scriptable URIs fall back to `ZenvoraLogo`.
- `[DataTable.tsx:DataTableInner]` — Auto-enables virtualization when `virtualize` is unset and `tableRows.length > 200`; wraps itself in a fallback `QueryClientProvider` (`retry: false`) when no ancestor `QueryClientContext` exists.
- `[Dialog.tsx:useTopLayerDialog]` — Always clears `dialog.returnValue = ''` on close and restores focus to `previousActiveRef.current` if still connected.
- `[Dropdown.tsx:Dropdown]` — Options array takes precedence over JSX `children` even when `options` is explicitly empty (`[]`).
- `[ErrorPanel.tsx:ErrorPanel]` — Returns `null` when `error` is falsy; clears clipboard copy confirmation timer on unmount.
- `[Sparkline.tsx:Sparkline]` — Renders a horizontal midline when `values.length` is `0` or `1`, or when all values are equal (`span === 0`).
- `[StatusPill.tsx:StatusPill]` & `[BrandLogo.tsx:BrandLogo]` — `pulse` and `compact` props are accepted in the type contract but intentionally unused in the current implementation.
- `[Toast.tsx:ToastRegion]` — Schedules `setTimeout` auto-dismiss only when `durationMs > 0` and clears all pending timers on cleanup.
- `[VirtualTable.tsx:VirtualTable]` — Clamps `activeIndex` to `[-1]` when `rows.length === 0` or `[0, rows.length - 1]` otherwise.

## Side Effects
- `[CommandPalette.tsx:CommandPalette]`, `[Dialog.tsx:useTopLayerDialog]` — Call native DOM `HTMLDialogElement.showModal()`, `show()`, `close()`, and `focus()` methods.
- `[Dialog.tsx:Drawer]` — Registers a `keydown` listener on the dialog element when open and non-blocking.
- `[Dropdown.tsx:Dropdown]`, `[Popover.tsx:PopoverMenu]` — Render menus via `createPortal` and register `document`/`window` listeners for `pointerdown`, `resize`, `scroll`, and (in `PopoverMenu`) `keydown`; `Dropdown` manages a 500ms `window.setTimeout` for typeahead and calls `scrollIntoView`.
- `[DataTable.tsx:DataTableInner]` — Subscribes to `IntersectionObserver` on the pagination sentinel (`rootMargin: '80px'`) and triggers `useInfiniteQuery` `fetchPage` calls.
- `[ErrorPanel.tsx:handleCopyDiagnostics]` — Writes JSON diagnostics to `navigator.clipboard.writeText` and runs a 2000ms `setTimeout` to reset copied state.
- `[Toast.tsx:ToastRegion]` — Runs `setTimeout` timers calling `onDismiss(toast.id)`.
- `[FreshnessBadge.tsx:FreshnessBadge]` — Reads `Date.now()` at render time to compute staleness and relative age.

## Verification
```bash
npm --prefix ui test
```
