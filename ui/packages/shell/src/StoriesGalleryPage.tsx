import { useState } from 'react';
import {
  Badge,
  Banner,
  BrandLogo,
  Button,
  Card,
  CardListSkeleton,
  ChartSkeleton,
  CommandPalette,
  DataTable,
  Drawer,
  Dropdown,
  EmptyIllustration,
  EmptyState,
  ErrorPanel,
  FilterBar,
  FreshnessBadge,
  ZenvoraLogo,
  Icon,
  IconButton,
  Input,
  KpiSparkCard,
  Modal,
  PageHeader,
  PopoverMenu,
  Select,
  SkeletonBlock,
  Sparkline,
  StatusPill,
  Stepper,
  TableRegion,
  TableSkeleton,
  Tabs,
  TechnicalDetails,
  ToastRegion,
  Tooltip,
  ViewSkeleton,
  VirtualTable,
  type ColumnDef,
  type VirtualTableColumn,
} from '@zenvora/design-system';

type GalleryState = 'default' | 'loading' | 'empty' | 'error' | 'disabled';

interface SampleRow {
  id: string;
  host: string;
  cpu: string;
}

const SAMPLE_ROWS: SampleRow[] = [
  { id: '1', host: 'prod-web-01', cpu: '42%' },
  { id: '2', host: 'prod-db-01', cpu: '78%' },
];

const DATA_COLUMNS: ColumnDef<SampleRow>[] = [
  { accessorKey: 'host', header: 'Host' },
  { accessorKey: 'cpu', header: 'CPU' },
];

const VIRTUAL_COLUMNS: VirtualTableColumn<unknown>[] = [
  { key: 'host', header: 'Host', render: (r) => (r as SampleRow).host },
  { key: 'cpu', header: 'CPU', render: (r) => (r as SampleRow).cpu },
];

export function StoriesGalleryPage() {
  const [galleryState, setGalleryState] = useState<GalleryState>('default');
  const [themePreview, setThemePreview] = useState<'dark' | 'light'>('dark');
  const [activeTab, setActiveTab] = useState('overview');
  const [dropdownVal, setDropdownVal] = useState('15m');
  const [inputVal, setInputVal] = useState('prod-web-01');
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const isDisabled = galleryState === 'disabled';
  const isLoading = galleryState === 'loading';
  const isEmpty = galleryState === 'empty';
  const isError = galleryState === 'error';

  return (
    <div
      data-theme={themePreview}
      style={{ padding: '1.5rem', display: 'grid', gap: '1.25rem' }}
    >
      <PageHeader
        title="Design System Component Gallery (#/stories)"
        description="Offline gallery of all 26 @zenvora/design-system primitives across interactive states."
      />

      <Card>
        <h3>Gallery Controls</h3>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
          {(['default', 'loading', 'empty', 'error', 'disabled'] as const).map((st) => (
            <Button
              key={st}
              variant={galleryState === st ? 'primary' : 'secondary'}
              onClick={() => setGalleryState(st)}
            >
              State: {st}
            </Button>
          ))}
          <Button
            variant="secondary"
            onClick={() => setThemePreview((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          >
            Theme: {themePreview}
          </Button>
        </div>
      </Card>

      {isError && (
        <ErrorPanel
          title="Simulated Error State"
          error={{ message: 'Sample error panel for gallery verification.', status: 500, causeClass: 'server' }}
          onRetry={() => setGalleryState('default')}
        />
      )}

      {isLoading ? (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <ViewSkeleton />
          <CardListSkeleton cards={2} label="Loading cards" />
          <ChartSkeleton />
          <TableSkeleton rows={3} label="Loading table" />
          <SkeletonBlock height="h16" width="w75" />
        </div>
      ) : isEmpty ? (
        <Card>
          <h3>Empty State</h3>
          <EmptyIllustration kind="no-data" />
          <EmptyState
            title="No items in empty state"
            description="Switch Gallery State back to default to inspect populated primitives."
          />
        </Card>
      ) : (
        <div style={{ display: 'grid', gap: '1rem' }}>
          <Card>
            <h3>1-6: Brand, Logos, Badges, Icons, Buttons</h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
              <BrandLogo name="kubernetes" />
              <ZenvoraLogo size={24} />
              <Badge>Badge</Badge>
              <StatusPill status="healthy" />
              <FreshnessBadge updatedAt={new Date().toISOString()} />
              <Icon name="search" />
              <Tooltip content="Tooltip preview">
                <IconButton icon="search" aria-label="Search" disabled={isDisabled} onClick={() => {}} />
              </Tooltip>
              <Button variant="primary" disabled={isDisabled} onClick={() => setModalOpen(true)}>
                Open Modal
              </Button>
              <Button variant="secondary" disabled={isDisabled} onClick={() => setDrawerOpen(true)}>
                Open Drawer
              </Button>
              <Button variant="secondary" disabled={isDisabled} onClick={() => setPaletteOpen(true)}>
                Command Palette
              </Button>
            </div>
          </Card>

          <Card>
            <h3>7-12: Inputs, Select, Dropdown, FilterBar, Tabs, Stepper</h3>
            <div style={{ display: 'grid', gap: '0.75rem' }}>
              <FilterBar>
                <Input
                  value={inputVal}
                  disabled={isDisabled}
                  onChange={(e) => setInputVal(e.target.value)}
                  aria-label="Sample input"
                />
                <Select
                  disabled={isDisabled}
                  value={dropdownVal}
                  onChange={(e) => setDropdownVal(e.target.value)}
                  aria-label="Sample select"
                >
                  <option value="15m">Last 15m</option>
                  <option value="1h">Last 1h</option>
                </Select>
                <Dropdown
                  value={dropdownVal}
                  disabled={isDisabled}
                  options={[
                    { value: '15m', label: 'Last 15m' },
                    { value: '1h', label: 'Last 1h' },
                  ]}
                  onChange={(e) => setDropdownVal(e.target.value)}
                />
              </FilterBar>
              <Tabs
                items={[
                  { id: 'overview', label: 'Overview' },
                  { id: 'details', label: 'Details' },
                ]}
                activeId={activeTab}
                onChange={setActiveTab}
              />
              <Stepper
                steps={[
                  { id: '1', label: 'Discover' },
                  { id: '2', label: 'Correlate' },
                  { id: '3', label: 'Resolve' },
                ]}
                activeIndex={1}
              />
            </div>
          </Card>

          <Card>
            <h3>13-18: Banner, KpiSparkCard, Sparkline, PopoverMenu, TechnicalDetails, ToastRegion</h3>
            <div style={{ display: 'grid', gap: '0.75rem' }}>
              <Banner tone="info" title="Gallery Banner">
                Offline component story preview active.
              </Banner>
              <KpiSparkCard
                label="CPU Utilization"
                value="42.5%"
                sparkline={[30, 35, 40, 42.5]}
              />
              <Sparkline values={[12, 18, 15, 22, 19]} />
              <PopoverMenu
                triggerLabel="Actions"
                items={[
                  { id: 'inspect', label: 'Inspect' },
                  { id: 'export', label: 'Export' },
                ]}
                onSelect={() => {}}
              />
              <TechnicalDetails summary="Technical Details">
                <code>component=StoriesGalleryPage</code>
              </TechnicalDetails>
              <ToastRegion
                toasts={[{ id: 't1', tone: 'info', title: 'Offline toast preview' }]}
                onDismiss={() => {}}
              />
            </div>
          </Card>

          <Card>
            <h3>19-26: TableRegion, DataTable, VirtualTable</h3>
            <div style={{ display: 'grid', gap: '0.75rem' }}>
              <TableRegion label="Sample TableRegion">
                <DataTable label="Sample DataTable" data={SAMPLE_ROWS} columns={DATA_COLUMNS} />
              </TableRegion>
              <VirtualTable
                label="Sample VirtualTable"
                rows={SAMPLE_ROWS}
                columns={VIRTUAL_COLUMNS}
                getRowKey={(r) => (r as SampleRow).id}
                height={140}
              />
            </div>
          </Card>
        </div>
      )}

      <Modal open={modalOpen} title="Sample Modal" onClose={() => setModalOpen(false)}>
        <p>Offline modal primitive preview.</p>
      </Modal>
      <Drawer open={drawerOpen} title="Sample Drawer" onClose={() => setDrawerOpen(false)}>
        <p>Offline drawer primitive preview.</p>
      </Drawer>
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        items={[{ id: 'home', label: 'Go to Home' }]}
        onSelect={() => setPaletteOpen(false)}
      />
    </div>
  );
}
