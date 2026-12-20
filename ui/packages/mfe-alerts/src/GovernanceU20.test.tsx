import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ActivityFeedPanel, TagEditorBar } from '@zenvora/design-system';
import type { CreateSavedViewInput, SavedViewItem } from '@zenvora/shell';

describe('U20 Cross-MFE Governance', () => {
  it('ActivityFeedPanel renders demo entries and expands metadata diff', () => {
    render(
      <ActivityFeedPanel
        resourceType="alert_rule"
        resourceId="rule-1"
        demoEntries={[
          {
            id: 'act-1',
            resource_type: 'alert_rule',
            resource_id: 'rule-1',
            actor: 'alice@example.com',
            action: 'updated',
            summary: 'Raised threshold from 80 to 90',
            created_at: new Date().toISOString(),
            metadata: { threshold: { before: 80, after: 90 } },
          },
        ]}
      />,
    );

    expect(screen.getByText('alice@example.com')).toBeTruthy();
    expect(screen.getByText('Raised threshold from 80 to 90')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show diff' }));
    expect(screen.getByText(/"threshold"/)).toBeTruthy();
  });

  it('TagEditorBar validates key=value format, enforces maxTags, and removes tags', () => {
    const onChange = vi.fn();
    render(
      <TagEditorBar
        tags={['env=prod']}
        maxTags={2}
        teams={[{ id: 'team-sre', name: 'SRE' }]}
        onChange={onChange}
      />,
    );

    const input = screen.getByLabelText('Add key=value tag');
    fireEvent.change(input, { target: { value: 'invalid-tag' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Tag/i }));
    expect(screen.getByRole('alert').textContent).toContain('key=value');
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'tier=backend' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Tag/i }));
    expect(onChange).toHaveBeenCalledWith({
      tags: ['env=prod', 'tier=backend'],
      ownerTeam: '',
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove tag env=prod' }));
    expect(onChange).toHaveBeenCalledWith({
      tags: [],
      ownerTeam: '',
    });
  });

  it('supports team-shared saved views with shared_team_ids and permission_level', () => {
    const input: CreateSavedViewInput = {
      scope: 'logs',
      name: 'SRE Error Logs',
      filters: { severity: ['error'] },
      visibility: 'team',
      shared_team_ids: ['team-sre'],
      permission_level: 'edit',
    };
    const item: SavedViewItem = {
      id: 'sv-1',
      scope: input.scope,
      name: input.name,
      filters: input.filters,
      pinned_nav: false,
      pinned_home: false,
      visibility: input.visibility ?? 'private',
      shared_team_ids: input.shared_team_ids,
      permission_level: input.permission_level,
    };

    expect(item.visibility).toBe('team');
    expect(item.shared_team_ids).toEqual(['team-sre']);
    expect(item.permission_level).toBe('edit');
  });
});
