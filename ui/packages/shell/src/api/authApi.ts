import { apiFetch, ApiError, serializeApiError } from './client';

export interface SsoDiscoveredProvider {
  id: string;
  name: string;
  protocol: 'oidc' | 'saml' | string;
  authorize_url?: string;
}

export interface SsoDiscoveryResponse {
  sso_configured: boolean;
  providers: SsoDiscoveredProvider[];
  tenant_id?: string;
  message?: string;
}

export interface AcceptInviteInput {
  token: string;
  display_name: string;
}

export interface AcceptInviteResponse {
  token: string;
  role: string;
  email: string;
  tenant_id: string;
  display_name: string;
}

export type AuthErrorCode =
  | 'wrong_credentials'
  | 'locked_account'
  | 'sso_failed'
  | 'expired_session'
  | 'no_permission'
  | 'invite_invalid'
  | 'unknown';

export interface AuthErrorGuidance {
  code: AuthErrorCode;
  title: string;
  message: string;
  nextStep: string;
  status?: number;
  requestId?: string;
}

export interface ClassifyAuthErrorContext {
  flow?: 'login' | 'sso' | 'invite' | 'session';
}

export async function discoverSsoByEmail(
  email: string,
  signal?: AbortSignal,
): Promise<SsoDiscoveryResponse> {
  return apiFetch<SsoDiscoveryResponse>('/api/v1/auth/sso/discover', '', {
    method: 'POST',
    body: JSON.stringify({ email: email.trim() }),
    signal,
  });
}

export async function acceptInvite(
  input: AcceptInviteInput,
  signal?: AbortSignal,
): Promise<AcceptInviteResponse> {
  return apiFetch<AcceptInviteResponse>('/api/v1/auth/invites/accept', '', {
    method: 'POST',
    body: JSON.stringify({
      token: input.token.trim(),
      display_name: input.display_name.trim(),
    }),
    signal,
  });
}

export function classifyAuthError(
  err: unknown,
  context: ClassifyAuthErrorContext = {},
): AuthErrorGuidance {
  const serialized =
    err instanceof ApiError ? serializeApiError(err) : serializeApiError(err);
  const status = serialized.status;
  const requestId = serialized.requestId;
  const detailLower = (serialized.detail ?? serialized.message ?? '').toLowerCase();

  if (status === 423 || status === 429 || detailLower.includes('locked') || detailLower.includes('rate limit')) {
    return {
      code: 'locked_account',
      title: 'Account temporarily locked',
      message: 'Too many unsuccessful sign-in attempts were detected for this account.',
      nextStep: 'Wait a few minutes and try again, or contact your workspace administrator to unlock access.',
      status,
      requestId,
    };
  }

  if (
    status === 410 ||
    (context.flow === 'invite' && status === 400) ||
    detailLower.includes('invite')
  ) {
    return {
      code: 'invite_invalid',
      title: 'Invitation is invalid or expired',
      message: 'This invitation link has expired, was already used, or is no longer valid.',
      nextStep: 'Ask your workspace administrator to send you a new invitation link.',
      status,
      requestId,
    };
  }

  if (
    context.flow === 'session' &&
    (status === 401 || detailLower.includes('expired') || detailLower.includes('session'))
  ) {
    return {
      code: 'expired_session',
      title: 'Session expired',
      message: 'Your session ended because of inactivity or an expired token.',
      nextStep: 'Sign in again to continue where you left off.',
      status,
      requestId,
    };
  }

  if (status === 403) {
    return {
      code: 'no_permission',
      title: 'Access denied',
      message: 'Your account is authenticated, but you do not have permission for this workspace or action.',
      nextStep: 'Switch to an authorized workspace or ask an administrator to update your role.',
      status,
      requestId,
    };
  }

  if (
    context.flow === 'sso' ||
    detailLower.includes('sso') ||
    detailLower.includes('oidc') ||
    detailLower.includes('saml')
  ) {
    return {
      code: 'sso_failed',
      title: 'Single sign-on could not complete',
      message: 'Your identity provider did not return a valid sign-in response.',
      nextStep: 'Try single sign-on again, or use email sign-in or an API token under Advanced.',
      status,
      requestId,
    };
  }

  if (status === 401) {
    if (detailLower.includes('expired') || detailLower.includes('timeout')) {
      return {
        code: 'expired_session',
        title: 'Session expired',
        message: 'Your credentials or session token are no longer active.',
        nextStep: 'Sign in again to start a fresh session.',
        status,
        requestId,
      };
    }
    return {
      code: 'wrong_credentials',
      title: 'Incorrect email, username, or token',
      message: 'The credentials you entered were not accepted by the server.',
      nextStep: 'Check your email, password, or API token and try again.',
      status,
      requestId,
    };
  }

  if (serialized.causeClass === 'network' || status === 0) {
    return {
      code: 'unknown',
      title: 'Unable to reach sign-in service',
      message: 'The browser could not connect to the Zenvora server.',
      nextStep: 'Check your network connection or verify the local server is running, then try again.',
      status,
      requestId,
    };
  }

  return {
    code: 'unknown',
    title: 'Sign-in could not be completed',
    message: 'An unexpected authentication error occurred.',
    nextStep: 'Try again in a moment. If the problem continues, contact your workspace administrator.',
    status,
    requestId,
  };
}

export function mapAuthErrorMessage(
  err: unknown,
  context: ClassifyAuthErrorContext = {},
): string {
  const guidance = classifyAuthError(err, context);
  return `${guidance.title}: ${guidance.message} ${guidance.nextStep}`;
}
