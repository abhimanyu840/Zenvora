import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE_URL = __ENV.ZENVORA_API_URL || 'http://127.0.0.1:8000';
const GATEWAY_URL = __ENV.ZENVORA_GATEWAY_HTTP_URL || 'http://127.0.0.1:4318';
const TOKEN = __ENV.ZENVORA_API_TOKEN || '';

const MODE = __ENV.K6_MODE || 'smoke';

export const options = {
  scenarios:
    MODE === 'full'
      ? {
          steady_reads: { executor: 'constant-vus', vus: 20, duration: '5m' },
          ingest_spike: {
            executor: 'ramping-vus',
            startVUs: 2,
            stages: [
              { duration: '30s', target: 30 },
              { duration: '1m', target: 30 },
              { duration: '30s', target: 0 },
            ],
            exec: 'ingestJson',
          },
        }
      : {
          smoke_reads: { executor: 'constant-vus', vus: 5, duration: '15s' },
          smoke_ingest: { executor: 'constant-vus', vus: 3, duration: '15s', exec: 'ingestJson' },
        },
  thresholds: {
    'http_req_duration{endpoint:read}': ['p(95)<500'],
    'http_req_duration{endpoint:metrics_query}': ['p(95)<1000'],
    'http_req_duration{endpoint:promql_range}': ['p(95)<1500'],
    'http_req_duration{endpoint:ingest}': ['p(99)<250'],
    http_req_failed: ['rate<0.01'],
  },
};

const authHeaders = {
  Authorization: `Bearer ${TOKEN}`,
  'Content-Type': 'application/json',
};

export default function () {
  const rHosts = http.get(`${BASE_URL}/api/v1/hosts?window=1h`, {
    headers: authHeaders,
    tags: { endpoint: 'read' },
  });
  check(rHosts, { 'hosts 200': (r) => r.status === 200 });

  const rMetrics = http.get(
    `${BASE_URL}/api/v1/metrics/query?metric_name=cpu.usage_pct&window=24h`,
    { headers: authHeaders, tags: { endpoint: 'metrics_query' } }
  );
  check(rMetrics, { 'metrics 200': (r) => r.status === 200 });

  const now = Math.floor(Date.now() / 1000);
  const rProm = http.get(
    `${BASE_URL}/api/v1/query_range?query=cpu.usage_pct&start=${now - 3600}&end=${now}&step=60s`,
    { headers: authHeaders, tags: { endpoint: 'promql_range' } }
  );
  check(rProm, { 'promql 200': (r) => r.status === 200 });

  sleep(0.2);
}

export function ingestJson() {
  const payload = JSON.stringify({
    host_id: `k6-host-${__VU}`,
    timestamp: new Date().toISOString(),
    metrics: { 'k6.cpu_pct': 42.5, 'k6.mem_mb': 512 },
    labels: { env: 'k6' },
  });
  const res = http.post(`${GATEWAY_URL}/api/v1/ingest/json`, payload, {
    headers: authHeaders,
    tags: { endpoint: 'ingest' },
  });
  check(res, { 'ingest 202': (r) => r.status === 202 });
  sleep(0.1);
}
