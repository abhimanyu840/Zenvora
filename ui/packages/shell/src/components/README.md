# Shell Components

## Overview
Shared shell-level overlay and modal components mounted by `AppShell`: the guided product tour overlay, in-context help drawer with inline SVG diagrams, and keyboard shortcut reference modal.

## Interface
- `[GuidedTourOverlay.tsx:GuidedTourOverlay]` — Renders a small `Modal` (`data-testid="guided-tour-overlay"`) stepping through `dictionary.tour.steps` with progress dots, counter badge, Skip/Back/Next/Finish controls, and `ArrowLeft`/`ArrowRight` navigation.
- `[InContextHelpDrawer.tsx:InContextHelpDrawer]` — Renders a right-side `Drawer` (`data-testid="in-context-help-drawer"`) when `uiShell.helpDrawerTopic` is set, showing localized topic explanation, an inline SVG diagram (`renderTopicDiagram`) for each of the 12 `HelpTopicId` values, and a link to `/help/guides?section=<slug>`.
- `[KeyboardShortcutsModal.tsx:KeyboardShortcutsModalProps]` — Interface `{ open: boolean; onClose: () => void }`.
- `[KeyboardShortcutsModal.tsx:KeyboardShortcutsModal]` — Renders a medium `Modal` (`data-testid="keyboard-shortcuts-modal"`) listing `GLOBAL_SHORTCUTS` (`Ctrl/Cmd+K`, `?`, `Esc`) and 9 `g` navigation chords (`NAVIGATION_CHORDS`).

## Invariants
- `[GuidedTourOverlay.tsx:GuidedTourOverlay]` — Returns `null` when `!tourOpen || !currentStep`; clamps `tourStep` to `[0, total - 1]`.
- `[InContextHelpDrawer.tsx:InContextHelpDrawer]` — Returns `null` when `uiShell.helpDrawerTopic` is nullish; maps unknown topics to `'getting-started'` via `HELP_TOPIC_TO_SECTION`.
- `[KeyboardShortcutsModal.tsx:KeyboardShortcutsModal]` — Interpolates `brand.name` from `selectBrandConfig` into the modal description.

## Side Effects
- `[GuidedTourOverlay.tsx:GuidedTourOverlay]` — Registers a `window` `keydown` listener for `ArrowLeft`/`ArrowRight` while open, focuses `[data-tour-next="true"]` on step changes, dispatches `setTourStep`/`stopTour`, and calls `navigate(step.route)`.
- `[InContextHelpDrawer.tsx:InContextHelpDrawer]` — Dispatches `closeHelpDrawer()` and calls `navigate(guidePath)` when clicking the full-guide link.

## Verification
```bash
npm --prefix ui test
```
