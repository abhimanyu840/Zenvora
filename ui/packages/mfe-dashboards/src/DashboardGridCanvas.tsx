import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import * as stylex from '@stylexjs/stylex';
import { EmptyState } from '@zenvora/design-system';
import type { ResolvedTheme } from '@zenvora/shell';
import type {
  DashboardLiveData,
  DashboardTimeRange,
  DashboardVariables,
  DashboardWidget,
} from './dashboardsApi';
import { DashboardWidgetCard } from './DashboardWidgetCard';
import { dashboardsStyles } from './dashboards.stylex';

export const GRID_COLUMNS = 12;
export const GRID_ROW_HEIGHT_PX = 110;
export const GRID_GAP_PX = 12;
export const GRID_ROW_STEP_PX = GRID_ROW_HEIGHT_PX + GRID_GAP_PX;
export const MIN_WIDGET_W = 3;
export const MAX_WIDGET_W = 12;
export const MIN_WIDGET_H = 2;
export const MAX_WIDGET_H = 6;

export interface DashboardGridCanvasProps {
  widgets: DashboardWidget[];
  liveData: DashboardLiveData;
  variables: DashboardVariables;
  theme: ResolvedTheme;
  timeRange?: DashboardTimeRange;
  editMode?: boolean;
  kioskMode?: boolean;
  demoData?: boolean;
  dashboardGroupId?: string;
  onChangeWidgets?: (nextWidgets: DashboardWidget[]) => void;
  onEditWidget?: (widget: DashboardWidget) => void;
  onDuplicateWidget?: (widget: DashboardWidget) => void;
  onRemoveWidget?: (widgetId: string) => void;
  onVisibleWidgetsChange?: (visibleWidgetIds: string[]) => void;
}

interface ActivePointerInteraction {
  mode: 'drag' | 'resize';
  widgetId: string;
  startClientX: number;
  startClientY: number;
  origX: number;
  origY: number;
  origW: number;
  origH: number;
  colStepPx: number;
}

export function clampWidgetGeometry(
  x: number,
  y: number,
  w: number,
  h: number,
): { x: number; y: number; w: number; h: number } {
  const clampedW = Math.max(MIN_WIDGET_W, Math.min(MAX_WIDGET_W, Math.round(w)));
  const clampedX = Math.max(0, Math.min(GRID_COLUMNS - clampedW, Math.round(x)));
  const maxWForX = GRID_COLUMNS - clampedX;
  const finalW = Math.max(MIN_WIDGET_W, Math.min(maxWForX, clampedW));
  const clampedY = Math.max(0, Math.round(y));
  const clampedH = Math.max(MIN_WIDGET_H, Math.min(MAX_WIDGET_H, Math.round(h)));
  return { x: clampedX, y: clampedY, w: finalW, h: clampedH };
}

export function DashboardGridCanvas({
  widgets,
  liveData,
  variables,
  theme,
  timeRange,
  editMode = false,
  kioskMode = false,
  demoData = false,
  dashboardGroupId,
  onChangeWidgets,
  onEditWidget,
  onDuplicateWidget,
  onRemoveWidget,
  onVisibleWidgetsChange,
}: DashboardGridCanvasProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const widgetsRef = useRef(widgets);
  const onChangeRef = useRef(onChangeWidgets);
  const onVisibleRef = useRef(onVisibleWidgetsChange);
  const itemElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const visibleIdsRef = useRef<Set<string>>(new Set());
  widgetsRef.current = widgets;
  onChangeRef.current = onChangeWidgets;
  onVisibleRef.current = onVisibleWidgetsChange;

  const [interaction, setInteraction] = useState<ActivePointerInteraction | null>(null);

  useEffect(() => {
    const callback = onVisibleRef.current;
    if (!callback) {
      return;
    }
    const allIds = widgets.map((w) => w.id);
    if (typeof IntersectionObserver === 'undefined') {
      visibleIdsRef.current = new Set(allIds);
      callback(allIds);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.widgetId;
          if (!id) {
            continue;
          }
          if (entry.isIntersecting) {
            if (!visibleIdsRef.current.has(id)) {
              visibleIdsRef.current.add(id);
              changed = true;
            }
          } else if (visibleIdsRef.current.has(id)) {
            visibleIdsRef.current.delete(id);
            changed = true;
          }
        }
        if (changed) {
          onVisibleRef.current?.(Array.from(visibleIdsRef.current));
        }
      },
      { rootMargin: '120px 0px' },
    );

    for (const [id, el] of itemElementsRef.current.entries()) {
      el.dataset.widgetId = id;
      observer.observe(el);
    }

    return () => {
      observer.disconnect();
    };
  }, [widgets]);

  const emitWidgetUpdate = useCallback(
    (widgetId: string, updater: (w: DashboardWidget) => DashboardWidget) => {
      const current = widgetsRef.current;
      let changed = false;
      const next = current.map((item) => {
        if (item.id !== widgetId) {
          return item;
        }
        const updated = updater(item);
        if (
          updated.x !== item.x ||
          updated.y !== item.y ||
          updated.w !== item.w ||
          updated.h !== item.h
        ) {
          changed = true;
        }
        return updated;
      });
      if (changed) {
        onChangeRef.current?.(next);
      }
    },
    [],
  );

  const handleMoveWidget = useCallback(
    (widgetId: string, dx: number, dy: number) => {
      if (!editMode || kioskMode) {
        return;
      }
      emitWidgetUpdate(widgetId, (w) => {
        const nextGeom = clampWidgetGeometry(w.x + dx, w.y + dy, w.w, w.h);
        return { ...w, ...nextGeom };
      });
    },
    [editMode, kioskMode, emitWidgetUpdate],
  );

  const handleResizeWidget = useCallback(
    (widgetId: string, dw: number, dh: number) => {
      if (!editMode || kioskMode) {
        return;
      }
      emitWidgetUpdate(widgetId, (w) => {
        const maxAllowedW = GRID_COLUMNS - w.x;
        const targetW = Math.max(MIN_WIDGET_W, Math.min(maxAllowedW, w.w + dw));
        const targetH = Math.max(MIN_WIDGET_H, Math.min(MAX_WIDGET_H, w.h + dh));
        return { ...w, w: targetW, h: targetH };
      });
    },
    [editMode, kioskMode, emitWidgetUpdate],
  );

  const beginPointerInteraction = useCallback(
    (mode: 'drag' | 'resize', widget: DashboardWidget, event: ReactPointerEvent<HTMLElement>) => {
      if (!editMode || kioskMode) {
        return;
      }
      event.preventDefault();
      const gridRect = gridRef.current?.getBoundingClientRect();
      const gridWidth = gridRect && gridRect.width > 0 ? gridRect.width : 1200;
      const colStepPx = Math.max(32, gridWidth / GRID_COLUMNS);
      setInteraction({
        mode,
        widgetId: widget.id,
        startClientX: event.clientX,
        startClientY: event.clientY,
        origX: widget.x,
        origY: widget.y,
        origW: widget.w,
        origH: widget.h,
        colStepPx,
      });
    },
    [editMode, kioskMode],
  );

  useEffect(() => {
    if (!interaction) {
      return;
    }

    const handlePointerMove = (event: PointerEvent) => {
      const deltaCols = Math.round((event.clientX - interaction.startClientX) / interaction.colStepPx);
      const deltaRows = Math.round((event.clientY - interaction.startClientY) / GRID_ROW_STEP_PX);

      emitWidgetUpdate(interaction.widgetId, (w) => {
        if (interaction.mode === 'drag') {
          const geom = clampWidgetGeometry(
            interaction.origX + deltaCols,
            interaction.origY + deltaRows,
            interaction.origW,
            interaction.origH,
          );
          return { ...w, ...geom };
        }
        const maxAllowedW = GRID_COLUMNS - interaction.origX;
        const nextW = Math.max(MIN_WIDGET_W, Math.min(maxAllowedW, interaction.origW + deltaCols));
        const nextH = Math.max(MIN_WIDGET_H, Math.min(MAX_WIDGET_H, interaction.origH + deltaRows));
        return { ...w, w: nextW, h: nextH };
      });
    };

    const handlePointerUp = () => {
      setInteraction(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [interaction, emitWidgetUpdate]);

  if (widgets.length === 0) {
    return (
      <EmptyState
        title="No widgets on this dashboard"
        description={
          editMode && !kioskMode
            ? 'Add a chart, table, number, health list, problem list, or text widget to get started.'
            : 'This dashboard does not have any widgets configured yet.'
        }
      />
    );
  }

  return (
    <div
      ref={gridRef}
      data-testid="dashboard-grid-canvas"
      {...stylex.props(dashboardsStyles.gridCanvas)}
    >
      {widgets.map((widget) => {
        const isActive = interaction?.widgetId === widget.id;
        return (
          <div
            key={widget.id}
            ref={(el) => {
              if (el) {
                itemElementsRef.current.set(widget.id, el);
              } else {
                itemElementsRef.current.delete(widget.id);
              }
            }}
            data-widget-id={widget.id}
            data-testid={`dashboard-grid-item-${widget.id}`}
            style={{
              gridColumn: `${widget.x + 1} / span ${widget.w}`,
              gridRow: `${widget.y + 1} / span ${widget.h}`,
            }}
            {...stylex.props(
              dashboardsStyles.gridItem,
              isActive && dashboardsStyles.gridItemActive,
            )}
          >
            <DashboardWidgetCard
              widget={widget}
              liveData={liveData}
              variables={variables}
              theme={theme}
              timeRange={timeRange}
              editMode={editMode}
              kioskMode={kioskMode}
              demoData={demoData}
              dashboardGroupId={dashboardGroupId}
              onEditWidget={onEditWidget}
              onDuplicateWidget={onDuplicateWidget}
              onRemoveWidget={onRemoveWidget}
              onMoveWidget={handleMoveWidget}
              onResizeWidget={handleResizeWidget}
              onStartPointerDrag={(w, e) => beginPointerInteraction('drag', w, e)}
              onStartPointerResize={(w, e) => beginPointerInteraction('resize', w, e)}
            />
          </div>
        );
      })}
    </div>
  );
}
