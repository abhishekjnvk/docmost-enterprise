import { HttpException, HttpStatus } from '@nestjs/common';
import {
  IntegrationNeedsConnectionError,
  IntegrationNotInstalledError,
} from '../../../core/integration/integration-access.service';
import {
  ProviderApiError,
  TokenExpiredError,
  TokenInvalidError,
  UnfurlForbiddenError,
} from '../../../core/integration/registry/integration-provider.interface';

// The client reads `error.response.data.code`, so every storage failure carries one.
export type StorageErrorBody = {
  code: string;
  integrationId?: string;
  retryAfterSeconds?: number;
};

function fail(
  status: HttpStatus,
  body: StorageErrorBody,
): HttpException {
  return new HttpException(body, status);
}

export function toStorageHttpError(error: unknown): HttpException {
  if (error instanceof HttpException) return error;

  if (error instanceof IntegrationNotInstalledError) {
    return fail(HttpStatus.BAD_REQUEST, { code: 'not_installed' });
  }
  if (error instanceof IntegrationNeedsConnectionError) {
    return fail(HttpStatus.CONFLICT, {
      code: 'needs_connection',
      integrationId: error.details?.integrationId,
    });
  }
  // A revoked or unrefreshable token means the member has to connect again.
  if (error instanceof TokenInvalidError || error instanceof TokenExpiredError) {
    return fail(HttpStatus.CONFLICT, { code: 'needs_connection' });
  }
  if (error instanceof UnfurlForbiddenError) {
    return fail(HttpStatus.FORBIDDEN, { code: 'forbidden' });
  }
  if (error instanceof ProviderApiError) {
    if (error.status === 429) {
      return fail(HttpStatus.TOO_MANY_REQUESTS, {
        code: 'rate_limited',
        ...(error.retryAfterSeconds !== undefined
          ? { retryAfterSeconds: error.retryAfterSeconds }
          : {}),
      });
    }
    // Providers answer 403/404 for an item the linked account cannot see.
    if (error.status === 403) return fail(HttpStatus.FORBIDDEN, { code: 'forbidden' });
    if (error.status === 404) return fail(HttpStatus.NOT_FOUND, { code: 'not_found' });
    if (error.status === 400 || error.status === 409) {
      return fail(HttpStatus.BAD_REQUEST, { code: 'bad_request' });
    }
    return fail(HttpStatus.BAD_GATEWAY, { code: 'provider_error' });
  }
  return fail(HttpStatus.BAD_GATEWAY, { code: 'provider_error' });
}

// A provider message we cannot map is still a client-visible code, never a stack.
export function providerErrorCode(code: string): HttpException {
  return fail(HttpStatus.BAD_REQUEST, { code });
}
