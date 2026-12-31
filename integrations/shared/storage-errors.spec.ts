import { HttpException } from '@nestjs/common';
import {
  IntegrationNeedsConnectionError,
  IntegrationNotInstalledError,
} from '../../../core/integration/integration-access.service';
import {
  ProviderApiError,
  TokenInvalidError,
  UnfurlForbiddenError,
} from '../../../core/integration/registry/integration-provider.interface';
import { toStorageHttpError } from './storage-errors';

function codeOf(error: unknown): string {
  const http = toStorageHttpError(error);
  expect(http).toBeInstanceOf(HttpException);
  return (http.getResponse() as { code: string }).code;
}

describe('storage error mapping', () => {
  it('asks the member to connect when the integration is installed but unlinked', () => {
    const http = toStorageHttpError(
      new IntegrationNeedsConnectionError({
        needsConnection: true,
        integrationId: 'integration-1',
        integrationType: 'dropbox',
        integrationName: 'Dropbox',
        title: 'Dropbox',
      }),
    );
    expect(http.getStatus()).toBe(409);
    expect(http.getResponse()).toMatchObject({
      code: 'needs_connection',
      integrationId: 'integration-1',
    });
  });

  it('reports a workspace without the integration', () => {
    expect(codeOf(new IntegrationNotInstalledError('dropbox'))).toBe(
      'not_installed',
    );
  });

  it('treats a dead token as a connection problem', () => {
    expect(codeOf(new TokenInvalidError())).toBe('needs_connection');
  });

  it('maps provider failures onto the codes the client renders', () => {
    expect(codeOf(new UnfurlForbiddenError())).toBe('forbidden');
    expect(codeOf(new ProviderApiError('Dropbox', 404, 'not_found'))).toBe(
      'not_found',
    );
    expect(codeOf(new ProviderApiError('Dropbox', 409, 'conflict'))).toBe(
      'bad_request',
    );
    expect(codeOf(new ProviderApiError('Dropbox', 500, 'boom'))).toBe(
      'provider_error',
    );
    expect(codeOf(new Error('unexpected'))).toBe('provider_error');
  });

  it('passes a rate limit window through', () => {
    const http = toStorageHttpError(
      new ProviderApiError('Dropbox', 429, 'slow down', 42),
    );
    expect(http.getStatus()).toBe(429);
    expect(http.getResponse()).toMatchObject({
      code: 'rate_limited',
      retryAfterSeconds: 42,
    });
  });
});
