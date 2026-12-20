import * as stylex from '@stylexjs/stylex';
import { TechnicalDetails } from '@zenvora/design-system';
import { connectionsStyles } from '../connections.stylex';

export interface SecurityAccessPanelProps {
  readOnlyAccessSummary: string;
  defaultOpen?: boolean;
}

export function SecurityAccessPanel({
  readOnlyAccessSummary,
  defaultOpen = false,
}: SecurityAccessPanelProps) {
  return (
    <TechnicalDetails
      summary="How it works / what we access (read-only)"
      hideSummary="Hide read-only access details"
      defaultOpen={defaultOpen}
    >
      <div {...stylex.props(connectionsStyles.formStack)}>
        <div>{readOnlyAccessSummary}</div>
        <div>
          Zenvora requests read-only least-privilege scopes only and never stores raw passwords,
          API tokens, or private keys in PostgreSQL.
        </div>
      </div>
    </TechnicalDetails>
  );
}
