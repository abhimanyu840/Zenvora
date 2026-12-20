import * as stylex from '@stylexjs/stylex';
import { Badge, Button, Card, StatusPill } from '@zenvora/design-system';
import type { IntegrationCatalogItem } from '../catalog/integrationCatalog';
import { connectionsStyles } from '../connections.stylex';
import { classifyConnectorError } from '../errorClassifier';
import { DataFlowSummary } from './DataFlowSummary';
import { IntegrationIcon } from './IntegrationIcon';
import { SecurityAccessPanel } from './SecurityAccessPanel';

export type IntegrationCardStatus = 'Not connected' | 'Connected' | 'Error';

export interface IntegrationCatalogCardDataFlow {
  intervalSeconds?: number;
  lastSuccessAt?: string | null;
  itemsSynced?: number;
}

export interface IntegrationCatalogCardProps {
  item: IntegrationCatalogItem;
  status: IntegrationCardStatus;
  dataFlow?: IntegrationCatalogCardDataFlow;
  errorSummary?: string | null;
  onConnect: (item: IntegrationCatalogItem) => void;
}

export function IntegrationCatalogCard({
  item,
  status,
  dataFlow,
  errorSummary,
  onConnect,
}: IntegrationCatalogCardProps) {
  const statusTone =
    status === 'Connected' ? 'ok' : status === 'Error' ? 'crit' : 'neutral';
  const classifiedError =
    status === 'Error' || errorSummary
      ? classifyConnectorError(errorSummary)
      : null;

  return (
    <Card>
      <div {...stylex.props(connectionsStyles.catalogCardBody)}>
        <div {...stylex.props(connectionsStyles.catalogCardHeader)}>
          <div {...stylex.props(connectionsStyles.catalogTitleRow)}>
            <span {...stylex.props(connectionsStyles.catalogIconWrap)}>
              <IntegrationIcon iconId={item.iconId} size={20} />
            </span>
            <div>
              <h3 {...stylex.props(connectionsStyles.itemTitle)}>{item.name}</h3>
              <div {...stylex.props(connectionsStyles.actions)}>
                <Badge tone="neutral">{item.setupTime}</Badge>
              </div>
            </div>
          </div>
          <StatusPill tone={statusTone} label={status} />
        </div>

        <p {...stylex.props(connectionsStyles.bodyText)}>{item.valueProp}</p>

        {status === 'Connected' ? (
          <DataFlowSummary
            sourceName={item.name}
            intervalSeconds={dataFlow?.intervalSeconds}
            lastSuccessAt={dataFlow?.lastSuccessAt}
            itemsSynced={dataFlow?.itemsSynced}
          />
        ) : null}

        {classifiedError ? (
          <div role="alert" {...stylex.props(connectionsStyles.errorBanner)}>
            <strong>{classifiedError.title}:</strong> {classifiedError.summary}{' '}
            <span>{classifiedError.remediation}</span>
          </div>
        ) : null}

        <SecurityAccessPanel readOnlyAccessSummary={item.readOnlyAccessSummary} />

        <div {...stylex.props(connectionsStyles.actions)}>
          <Button variant="primary" type="button" onClick={() => onConnect(item)}>
            Connect
          </Button>
        </div>
      </div>
    </Card>
  );
}
