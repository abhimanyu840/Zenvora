import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import * as stylex from '@stylexjs/stylex';
import { Badge, Button, Input } from '@zenvora/design-system';
import { tokens } from '@zenvora/styles/tokens.stylex';
import type { MetricTargetOption, TargetFilterState } from './metricsApi';

export interface TargetPickerProps {
  targets: MetricTargetOption[];
  value: TargetFilterState;
  onChange: (next: TargetFilterState) => void;
  label?: string;
}

const targetStyles = stylex.create({
  root: {
    position: 'relative',
    display: 'inline-flex',
    flexDirection: 'column',
    gap: '6px',
  },
  fieldLabel: {
    fontSize: '12px',
    fontWeight: 600,
    color: tokens.textMuted,
    fontFamily: tokens.fontSans,
  },
  triggerContent: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    maxWidth: '300px',
  },
  triggerText: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  popover: {
    position: 'absolute',
    top: '100%',
    left: 0,
    zIndex: 40,
    marginTop: '6px',
    width: '400px',
    maxWidth: '90vw',
    backgroundColor: tokens.bgSurface,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: tokens.borderStrong,
    borderRadius: tokens.radiusMd,
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceMd,
    boxShadow: '0 16px 40px rgba(0, 0, 0, 0.45)',
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  actionBar: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  scrollArea: {
    maxHeight: '320px',
    overflowY: 'auto',
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
    paddingRight: '2px',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: '4px',
  },
  sectionTitle: {
    fontSize: '12px',
    fontWeight: 700,
    color: tokens.textMuted,
    paddingTop: '4px',
    paddingInline: '4px',
  },
  checkRow: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingBlock: '6px',
    paddingInline: '8px',
    borderRadius: tokens.radiusSm,
    cursor: 'pointer',
    fontSize: '13px',
    color: tokens.textPrimary,
    ':hover': {
      backgroundColor: tokens.bgSurfaceHover,
    },
  },
  checkLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    minWidth: 0,
    flex: 1,
  },
  hostMeta: {
    display: 'flex',
    flexDirection: 'column',
    minWidth: 0,
  },
  hostName: {
    fontSize: '13px',
    fontWeight: 600,
    color: tokens.textPrimary,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  hostId: {
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    color: tokens.textMuted,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  monoText: {
    fontSize: '12px',
    fontFamily: tokens.fontMono,
    color: tokens.textPrimary,
  },
  emptyText: {
    paddingBlock: tokens.spaceMd,
    paddingInline: tokens.spaceSm,
    fontSize: '12px',
    color: tokens.textMuted,
    textAlign: 'center',
  },
});

function toggleValue(list: string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

function summarizeSelection(
  value: TargetFilterState,
  targets: MetricTargetOption[],
): string {
  const totalCount = value.hosts.length + value.groups.length + value.tags.length;
  if (totalCount === 0) {
    return 'All servers & devices';
  }
  if (value.hosts.length === 1 && value.groups.length === 0 && value.tags.length === 0) {
    const match = targets.find((t) => t.host_id === value.hosts[0]);
    return match?.hostname || value.hosts[0];
  }
  const parts: string[] = [];
  if (value.hosts.length > 0) {
    parts.push(`${value.hosts.length} ${value.hosts.length === 1 ? 'host' : 'hosts'}`);
  }
  if (value.groups.length > 0) {
    parts.push(`${value.groups.length} ${value.groups.length === 1 ? 'group' : 'groups'}`);
  }
  if (value.tags.length > 0) {
    parts.push(`${value.tags.length} ${value.tags.length === 1 ? 'tag' : 'tags'}`);
  }
  return `Compare: ${parts.join(' / ')}`;
}

export function TargetPicker({
  targets,
  value,
  onChange,
  label = 'Servers & devices',
}: TargetPickerProps) {
  const labelId = useId();
  const contentId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);

  const distinctGroups = useMemo(() => {
    const set = new Set<string>();
    for (const target of targets) {
      const grp = target.group?.trim();
      if (grp) {
        set.add(grp);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [targets]);

  const distinctTags = useMemo(() => {
    const set = new Set<string>();
    for (const target of targets) {
      for (const [k, v] of Object.entries(target.tags || {})) {
        const key = k.trim();
        const val = String(v).trim();
        if (key && val) {
          set.add(`${key}=${val}`);
        }
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [targets]);

  const query = search.trim().toLowerCase();

  const matchingHosts = useMemo(() => {
    if (!query) {
      return targets;
    }
    return targets.filter((t) => {
      const tagStr = Object.entries(t.tags || {})
        .map(([k, v]) => `${k}=${v}`)
        .join(' ')
        .toLowerCase();
      return (
        t.host_id.toLowerCase().includes(query) ||
        t.hostname.toLowerCase().includes(query) ||
        t.host_type.toLowerCase().includes(query) ||
        (t.group ?? '').toLowerCase().includes(query) ||
        tagStr.includes(query)
      );
    });
  }, [targets, query]);

  const matchingGroups = useMemo(() => {
    if (!query) {
      return distinctGroups;
    }
    return distinctGroups.filter((g) => g.toLowerCase().includes(query));
  }, [distinctGroups, query]);

  const matchingTags = useMemo(() => {
    if (!query) {
      return distinctTags;
    }
    return distinctTags.filter((tag) => tag.toLowerCase().includes(query));
  }, [distinctTags, query]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
        focusTrigger();
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [open]);

  const focusTrigger = () => {
    const btn = rootRef.current?.querySelector('button');
    if (btn instanceof HTMLButtonElement) {
      btn.focus();
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      setOpen(false);
      focusTrigger();
      return;
    }
    if (event.key === 'Tab') {
      const dialog = event.currentTarget;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !dialog.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  const hasSelection =
    value.hosts.length > 0 || value.groups.length > 0 || value.tags.length > 0;
  const summaryText = summarizeSelection(value, targets);

  const handleCompareServers = () => {
    const candidateHosts = (matchingHosts.length > 0 ? matchingHosts : targets)
      .slice(0, 4)
      .map((t) => t.host_id);
    if (candidateHosts.length === 0) {
      return;
    }
    onChange({
      ...value,
      hosts: candidateHosts,
    });
  };

  return (
    <div ref={rootRef} {...stylex.props(targetStyles.root)}>
      <span id={labelId} {...stylex.props(targetStyles.fieldLabel)}>
        {label}
      </span>
      <Button
        type="button"
        variant="secondary"
        aria-labelledby={`${labelId} ${contentId}`}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span id={contentId} {...stylex.props(targetStyles.triggerContent)}>
          <span {...stylex.props(targetStyles.triggerText)}>{summaryText}</span>
          {value.hosts.length > 1 ? <Badge tone="ok">{value.hosts.length}</Badge> : null}
        </span>
      </Button>

      {open ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Target filter picker"
          onKeyDown={handleKeyDown}
          {...stylex.props(targetStyles.popover)}
        >
          <Input
            autoFocus
            type="search"
            aria-label="Filter targets"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter hosts, groups, or tags..."
          />

          <div {...stylex.props(targetStyles.actionBar)}>
            <Button
              type="button"
              variant="secondary"
              disabled={targets.length === 0}
              onClick={handleCompareServers}
            >
              Compare servers
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={!hasSelection}
              onClick={() => onChange({ hosts: [], groups: [], tags: [] })}
            >
              Clear selection
            </Button>
          </div>

          <div {...stylex.props(targetStyles.scrollArea)}>
            {matchingHosts.length > 0 ? (
              <div {...stylex.props(targetStyles.section)}>
                <div {...stylex.props(targetStyles.sectionTitle)}>Servers &amp; Devices</div>
                {matchingHosts.map((host) => {
                  const checked = value.hosts.includes(host.host_id);
                  return (
                    <label key={host.host_id} {...stylex.props(targetStyles.checkRow)}>
                      <span {...stylex.props(targetStyles.checkLeft)}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            onChange({
                              ...value,
                              hosts: toggleValue(value.hosts, host.host_id),
                            })
                          }
                        />
                        <span {...stylex.props(targetStyles.hostMeta)}>
                          <span {...stylex.props(targetStyles.hostName)}>
                            {host.hostname || host.host_id}
                          </span>
                          <span {...stylex.props(targetStyles.hostId)}>{host.host_id}</span>
                        </span>
                      </span>
                      <Badge tone={checked ? 'ok' : 'neutral'}>{host.host_type || 'host'}</Badge>
                    </label>
                  );
                })}
              </div>
            ) : null}

            {matchingGroups.length > 0 ? (
              <div {...stylex.props(targetStyles.section)}>
                <div {...stylex.props(targetStyles.sectionTitle)}>Groups</div>
                {matchingGroups.map((group) => {
                  const checked = value.groups.includes(group);
                  return (
                    <label key={group} {...stylex.props(targetStyles.checkRow)}>
                      <span {...stylex.props(targetStyles.checkLeft)}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            onChange({
                              ...value,
                              groups: toggleValue(value.groups, group),
                            })
                          }
                        />
                        <span {...stylex.props(targetStyles.monoText)}>{group}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : null}

            {matchingTags.length > 0 ? (
              <div {...stylex.props(targetStyles.section)}>
                <div {...stylex.props(targetStyles.sectionTitle)}>Tags</div>
                {matchingTags.map((tag) => {
                  const checked = value.tags.includes(tag);
                  return (
                    <label key={tag} {...stylex.props(targetStyles.checkRow)}>
                      <span {...stylex.props(targetStyles.checkLeft)}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            onChange({
                              ...value,
                              tags: toggleValue(value.tags, tag),
                            })
                          }
                        />
                        <span {...stylex.props(targetStyles.monoText)}>{tag}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : null}

            {matchingHosts.length === 0 &&
            matchingGroups.length === 0 &&
            matchingTags.length === 0 ? (
              <div {...stylex.props(targetStyles.emptyText)}>
                No hosts, groups, or tags available.
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
