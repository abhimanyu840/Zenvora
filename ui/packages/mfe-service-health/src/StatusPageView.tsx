import { useEffect, useState } from 'react';
import { Card, StatusPill } from '@zenvora/design-system';
import { apiFetch, useAppSelector, useI18n } from '@zenvora/shell';

export interface StatusPageComponent {
  name: string;
  status: 'operational' | 'degraded' | 'outage' | string;
  uptime_30d: number;
  uptime_90d: number;
}

export interface StatusPageIncident {
  id: string;
  title: string;
  severity: 'critical' | 'warning' | 'info' | string;
  status: string;
  updated_at: string;
}

export interface StatusPagePayload {
  overall_status: 'operational' | 'degraded' | 'outage' | string;
  updated_at: string;
  components: StatusPageComponent[];
  active_incidents: StatusPageIncident[];
}

const DEMO_STATUS_PAGE: StatusPagePayload = {
  overall_status: 'operational',
  updated_at: '2026-12-13T12:00:00Z',
  components: [
    { name: 'Ingestion Gateway', status: 'operational', uptime_30d: 99.98, uptime_90d: 99.95 },
    { name: 'Control Plane API', status: 'operational', uptime_30d: 99.99, uptime_90d: 99.97 },
    { name: 'Alerting & Notifications', status: 'operational', uptime_30d: 99.94, uptime_90d: 99.91 },
    { name: 'AI RCA Engine', status: 'operational', uptime_30d: 99.9, uptime_90d: 99.88 },
  ],
  active_incidents: [],
};

function mapPillStatus(status: string): 'healthy' | 'warning' | 'critical' {
  if (status === 'operational' || status === 'healthy') return 'healthy';
  if (status === 'degraded' || status === 'warning') return 'warning';
  return 'critical';
}

export function StatusPageView() {
  const { t } = useI18n();
  const token = useAppSelector((s) => s.auth.token);
  const dataMode = useAppSelector((s) => s.uiShell.dataMode);
  const [data, setData] = useState<StatusPagePayload>(DEMO_STATUS_PAGE);

  useEffect(() => {
    if (dataMode === 'demo' || !token) {
      setData(DEMO_STATUS_PAGE);
      return;
    }
    const controller = new AbortController();
    void apiFetch<StatusPagePayload>('/api/v1/status-page', token, {
      method: 'GET',
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted && res?.components) {
          setData(res);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setData(DEMO_STATUS_PAGE);
        }
      });
    return () => controller.abort();
  }, [dataMode, token]);

  return (
    <div style={{ display: 'grid', gap: '16px', padding: '24px', maxWidth: '960px', margin: '0 auto' }}>
      <Card>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h1 style={{ margin: 0, fontSize: '22px' }}>{t('statusPage.title')}</h1>
            <p style={{ margin: '4px 0 0', opacity: 0.75, fontSize: '13px' }}>
              {t('statusPage.subtitle')} · {data.updated_at}
            </p>
          </div>
          <StatusPill
            status={mapPillStatus(data.overall_status)}
            label={
              data.overall_status === 'operational'
                ? t('statusPage.allOperational')
                : data.overall_status
            }
          />
        </div>
      </Card>

      <Card>
        <h2 style={{ margin: '0 0 12px', fontSize: '16px' }}>{t('statusPage.componentsTitle')}</h2>
        <div style={{ display: 'grid', gap: '12px' }}>
          {data.components.map((comp) => (
            <div
              key={comp.name}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '10px 12px',
                borderRadius: '8px',
                border: '1px solid rgba(148, 163, 184, 0.25)',
                flexWrap: 'wrap',
                gap: '8px',
              }}
            >
              <div>
                <strong>{comp.name}</strong>
                <div style={{ fontSize: '12px', opacity: 0.75 }}>
                  30d: {comp.uptime_30d.toFixed(2)}% · 90d: {comp.uptime_90d.toFixed(2)}%
                </div>
              </div>
              <StatusPill status={mapPillStatus(comp.status)} label={comp.status} />
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <h2 style={{ margin: '0 0 12px', fontSize: '16px' }}>{t('statusPage.incidentsTitle')}</h2>
        {data.active_incidents.length === 0 ? (
          <div style={{ fontSize: '13px', opacity: 0.75 }}>{t('statusPage.noIncidents')}</div>
        ) : (
          <div style={{ display: 'grid', gap: '10px' }}>
            {data.active_incidents.map((inc) => (
              <div
                key={inc.id}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '10px 12px',
                  borderRadius: '8px',
                  border: '1px solid rgba(148, 163, 184, 0.25)',
                }}
              >
                <div>
                  <strong>{inc.title}</strong>
                  <div style={{ fontSize: '12px', opacity: 0.75 }}>
                    {inc.status} · {inc.updated_at}
                  </div>
                </div>
                <StatusPill status={mapPillStatus(inc.severity)} label={inc.severity} />
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
