import * as stylex from '@stylexjs/stylex';
import { Modal } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import { useAppSelector } from '../store/store';
import { selectBrandConfig } from '../store/uiShellSlice';

export interface KeyboardShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

interface ShortcutRow {
  readonly keys: readonly string[];
  readonly description: string;
}

const GLOBAL_SHORTCUTS: readonly ShortcutRow[] = [
  { keys: ['Ctrl/Cmd', 'K'], description: 'Open command palette' },
  { keys: ['?'], description: 'Show keyboard shortcuts' },
  { keys: ['Esc'], description: 'Close dialog / exit wallboard' },
];

const NAVIGATION_CHORDS: readonly ShortcutRow[] = [
  { keys: ['g', 'h'], description: 'Home' },
  { keys: ['g', 's'], description: 'Servers & Devices' },
  { keys: ['g', 'p'], description: 'Problems' },
  { keys: ['g', 'a'], description: 'Alert Rules' },
  { keys: ['g', 'm'], description: 'Metrics' },
  { keys: ['g', 'l'], description: 'Logs' },
  { keys: ['g', 'd'], description: 'Dashboards & Reports' },
  { keys: ['g', 'o'], description: 'Service Health & SLOs' },
  { keys: ['g', '?'], description: 'Help Center' },
];

const styles = stylex.create({
  root: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceLg,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  sectionTitle: {
    margin: 0,
    fontSize: '12px',
    fontWeight: 600,
    letterSpacing: '0.02em',
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  table: {
    width: '100%',
    borderCollapse: 'collapse',
  },
  row: {
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
  descCell: {
    paddingBlock: '8px',
    paddingRight: tokens.spaceMd,
    fontSize: '13px',
    color: tokens.textPrimary,
    fontFamily: tokens.fontSans,
  },
  keysCell: {
    paddingBlock: '8px',
    textAlign: 'right',
    whiteSpace: 'nowrap',
  },
  keysGroup: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
  },
  kbd: {
    display: 'inline-block',
    paddingBlock: '2px',
    paddingInline: '6px',
    borderRadius: tokens.radiusSm,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurface,
    color: tokens.textPrimary,
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    lineHeight: 1.4,
  },
});

function ShortcutTable({
  title,
  rows,
}: {
  title: string;
  rows: readonly ShortcutRow[];
}) {
  return (
    <section {...stylex.props(styles.section)}>
      <h3 {...stylex.props(styles.sectionTitle)}>{title}</h3>
      <table {...stylex.props(styles.table)}>
        <tbody>
          {rows.map((row) => (
            <tr key={row.keys.join('+')} {...stylex.props(styles.row)}>
              <td {...stylex.props(styles.descCell)}>{row.description}</td>
              <td {...stylex.props(styles.keysCell)}>
                <span {...stylex.props(styles.keysGroup)}>
                  {row.keys.map((keyLabel) => (
                    <kbd key={keyLabel} {...stylex.props(styles.kbd)}>
                      {keyLabel}
                    </kbd>
                  ))}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function KeyboardShortcutsModal({
  open,
  onClose,
}: KeyboardShortcutsModalProps) {
  const brand = useAppSelector(selectBrandConfig);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Keyboard shortcuts"
      description={`Navigate ${brand.name} without leaving the keyboard.`}
      size="md"
    >
      <div data-testid="keyboard-shortcuts-modal" {...stylex.props(styles.root)}>
        <ShortcutTable title="Global" rows={GLOBAL_SHORTCUTS} />
        <ShortcutTable title="Go-to navigation chords (press g, then key)" rows={NAVIGATION_CHORDS} />
      </div>
    </Modal>
  );
}
