import * as stylex from '@stylexjs/stylex';
import { Badge, Button, Card } from '@zenvora/design-system';
import { tokens } from '@zenvora/design-system/tokens.stylex';
import {
  buildSavedViewUrl,
  useI18n,
  type SavedViewItem,
  type SavedViewScope,
} from '@zenvora/shell';

const styles = stylex.create({
  body: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceSm,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
  },
  title: {
    margin: 0,
    fontSize: '15px',
    fontWeight: 600,
    color: tokens.textPrimary,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: tokens.spaceXs,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.spaceSm,
    paddingTop: tokens.spaceXs,
    paddingBottom: tokens.spaceXs,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: tokens.borderSubtle,
  },
  linkGroup: {
    display: 'flex',
    alignItems: 'center',
    gap: tokens.spaceSm,
    minWidth: 0,
  },
  link: {
    color: tokens.accentPrimary,
    fontSize: '13px',
    fontWeight: 600,
    textDecoration: 'none',
    ':hover': {
      textDecoration: 'underline',
    },
  },
});

const SCOPE_LABELS: Record<SavedViewScope, string> = {
  servers: 'Servers',
  logs: 'Logs',
  problems: 'Problems',
  metrics: 'Metrics',
};

export interface PinnedViewsCardProps {
  views: SavedViewItem[];
  onUnpin: (id: string) => void;
}

export function PinnedViewsCard({ views, onUnpin }: PinnedViewsCardProps) {
  const { t } = useI18n();

  if (views.length === 0) {
    return null;
  }

  return (
    <Card>
      <section
        aria-label={t('savedViews.pinnedViews')}
        data-testid="pinned-views-card"
        {...stylex.props(styles.body)}
      >
        <div {...stylex.props(styles.header)}>
          <h3 {...stylex.props(styles.title)}>{t('savedViews.pinnedViews')}</h3>
          <Badge tone="neutral">{views.length}</Badge>
        </div>
        <ul {...stylex.props(styles.list)}>
          {views.map((view) => (
            <li key={view.id} {...stylex.props(styles.row)}>
              <div {...stylex.props(styles.linkGroup)}>
                <Badge tone="neutral">{SCOPE_LABELS[view.scope] ?? view.scope}</Badge>
                <a href={`#${buildSavedViewUrl(view)}`} {...stylex.props(styles.link)}>
                  {view.name}
                </a>
              </div>
              <Button
                type="button"
                variant="secondary"
                aria-label={`${t('savedViews.unpinFromHome')}: ${view.name}`}
                onClick={() => onUnpin(view.id)}
              >
                Unpin
              </Button>
            </li>
          ))}
        </ul>
      </section>
    </Card>
  );
}
