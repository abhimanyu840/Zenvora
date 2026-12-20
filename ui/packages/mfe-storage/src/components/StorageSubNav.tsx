import * as stylex from '@stylexjs/stylex';
import { Link, useLocation } from 'react-router';
import { Badge, type StatusKind } from '@zenvora/design-system';
import { useAppDispatch, useAppSelector } from '@zenvora/shell';
import { setCapacityUnit } from '../storageSlice';
import { storageStyles } from '../storage.stylex';

export function stateToStatusKind(state: string | null | undefined): StatusKind {
  switch (state) {
    case 'ok':
    case 'healthy':
      return 'healthy';
    case 'warning':
    case 'degraded':
      return 'warning';
    case 'critical':
      return 'critical';
    case 'not_reporting':
      return 'not_reporting';
    default:
      return 'unknown';
  }
}

const SUBNAV_ITEMS = [
  { to: '/storage', label: 'Overview', exact: true },
  { to: '/storage/arrays', label: 'Arrays', exact: false },
  { to: '/storage/capacity', label: 'Capacity & Forecast', exact: false },
  { to: '/storage/paths', label: 'Paths & Access', exact: false },
  { to: '/storage/initiators', label: 'Initiators', exact: false },
  { to: '/integrations', label: 'Storage Sources', exact: false },
] as const;

export interface StorageSubNavProps {
  showUnitToggle?: boolean;
}

export function StorageSubNav({ showUnitToggle = false }: StorageSubNavProps) {
  const location = useLocation();
  const dispatch = useAppDispatch();
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const unitMode = useAppSelector((s) => s.storage?.capacityUnit ?? 'binary');

  return (
    <div {...stylex.props(storageStyles.subNav)}>
      <nav aria-label="Storage navigation" {...stylex.props(storageStyles.navPills)}>
        {SUBNAV_ITEMS.map((item) => {
          const isActive = item.exact
            ? location.pathname === item.to
            : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
          return (
            <Link
              key={item.to}
              to={item.to}
              {...stylex.props(storageStyles.navLink, isActive && storageStyles.navLinkActive)}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
      <div {...stylex.props(storageStyles.pillGroup)}>
        {dataMode === 'demo' ? <Badge tone="warn">Demo Data</Badge> : null}
        {showUnitToggle ? (
          <div role="group" aria-label="Capacity unit mode" {...stylex.props(storageStyles.unitToggle)}>
            <button
              type="button"
              onClick={() => dispatch(setCapacityUnit('binary'))}
              {...stylex.props(
                storageStyles.unitBtn,
                unitMode === 'binary' && storageStyles.unitBtnActive,
              )}
            >
              GiB / TiB
            </button>
            <button
              type="button"
              onClick={() => dispatch(setCapacityUnit('decimal'))}
              {...stylex.props(
                storageStyles.unitBtn,
                unitMode === 'decimal' && storageStyles.unitBtnActive,
              )}
            >
              GB / TB
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
