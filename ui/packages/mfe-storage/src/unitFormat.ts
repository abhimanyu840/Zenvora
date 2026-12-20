export type CapacityUnitMode = 'binary' | 'decimal';

const BINARY_UNITS = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'] as const;
const DECIMAL_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const;

export function formatCapacityBytes(
  bytes: number | null | undefined,
  mode: CapacityUnitMode = 'binary',
): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return '—';
  }
  if (bytes === 0) {
    return '0 B';
  }
  const negative = bytes < 0;
  let value = Math.abs(bytes);
  const base = mode === 'binary' ? 1024 : 1000;
  const units = mode === 'binary' ? BINARY_UNITS : DECIMAL_UNITS;

  let unitIndex = 0;
  while (value >= base && unitIndex < units.length - 1) {
    value /= base;
    unitIndex += 1;
  }

  const formatted =
    unitIndex === 0
      ? Math.round(value).toString()
      : Number(value.toFixed(2)).toString();

  return `${negative ? '-' : ''}${formatted} ${units[unitIndex]}`;
}

export function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return '—';
  }
  return `${Number(value.toFixed(1))}%`;
}

export function getUnitFamilyLabel(mode: CapacityUnitMode): string {
  return mode === 'binary' ? 'Binary (GiB / TiB)' : 'Decimal (GB / TB)';
}
