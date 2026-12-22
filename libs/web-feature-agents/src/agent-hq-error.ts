import { apiFailure } from '@c3/web-data-access/errors';
import { m } from '@c3/web-i18n';

export interface FormattedAgentHqError {
  readonly message: string;
  readonly requestId?: string | undefined;
}

/**
 * Formats any API error into a localized message via exhaustive `ApiFailure` handling.
 * Never exposes raw server `detail`; includes `requestId` for server/unexpected failures.
 */
export function formatAgentHqError(error: unknown): FormattedAgentHqError {
  const failure = apiFailure(error);
  if (failure === undefined) {
    return { message: m.agents_error_server() };
  }
  switch (failure.kind) {
    case 'conflict':
      return { message: m.agents_error_conflict() };
    case 'invalid':
      return { message: m.agents_error_validation() };
    case 'not-found':
      return { message: m.agents_error_not_found() };
    case 'unauthorized':
    case 'forbidden':
      return { message: m.agents_error_unauthorized() };
    case 'rate-limited':
      return { message: m.agents_error_rate_limited() };
    case 'network':
      return { message: m.agents_error_network() };
    case 'precondition-required':
    case 'rejected':
    case 'server':
      return {
        message: m.agents_error_server(),
        requestId: failure.requestId || undefined,
      };
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}
