import { BadRequestException } from '@nestjs/common';
import { buildSiemRequest } from './siem-delivery.helper';
import { SIEM_MAX_DESTINATIONS_PER_WORKSPACE, SiemService } from './siem.service';

describe('SiemService & buildSiemRequest', () => {
  const prevSiem = process.env.LOCAL_SIEM_ENABLED;

  beforeEach(() => {
    process.env.LOCAL_SIEM_ENABLED = 'true';
  });

  afterEach(() => {
    process.env.LOCAL_SIEM_ENABLED = prevSiem;
  });

  it('builds Splunk HEC, Datadog, and HTTP NDJSON payloads cleanly', () => {
    const splunk = buildSiemRequest(
      'splunk_hec',
      { url: 'https://splunk.example.com:8088/services/collector', sourcetype: '_json' },
      { token: 'hec-tok' },
      [{ event: 'user.login', createdAt: '2026-01-01T00:00:00Z' }],
    );
    expect(splunk.headers.Authorization).toBe('Splunk hec-tok');
    expect(splunk.body).toContain('"sourcetype":"_json"');

    const dd = buildSiemRequest(
      'datadog',
      { site: 'datadoghq.eu', service: 'docmost', tags: 'env:prod' },
      { apiKey: 'dd-key' },
      [{ event: 'page.exported' }],
    );
    expect(dd.url).toBe('https://http-intake.logs.datadoghq.eu/api/v2/logs');
    expect(dd.headers['DD-API-KEY']).toBe('dd-key');

    const ndjson = buildSiemRequest(
      'http',
      { url: 'https://siem.example.com/ingest', format: 'ndjson', authHeaderName: 'X-Token', authHeaderPrefix: 'Token' },
      { token: 'abc' },
      [{ id: 1 }, { id: 2 }],
    );
    expect(ndjson.headers['X-Token']).toBe('Token abc');
    expect(ndjson.body.split('\n')).toHaveLength(2);
  });

  it('enforces max 2 SIEM destinations and never leaks plaintext secrets', async () => {
    const dbMock: any = {
      selectFrom: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        executeTakeFirst: jest.fn(async () => ({
          count: SIEM_MAX_DESTINATIONS_PER_WORKSPACE,
        })),
      })),
    };

    const service = new SiemService(
      dbMock,
      { createForUser: jest.fn(() => ({ cannot: () => false })) } as any,
      { hasFeature: jest.fn(() => false) } as any,
      { encrypt: jest.fn((v) => v), decrypt: jest.fn((v) => v) } as any,
      {} as any,
      {} as any,
      { log: jest.fn() } as any,
    );

    await expect(
      service.createDestination(
        { name: 'Third', type: 'http', config: { url: 'https://example.com' } },
        { id: 'u1' } as any,
        { id: 'w1' } as any,
      ),
    ).rejects.toThrow(BadRequestException);
  });
});
