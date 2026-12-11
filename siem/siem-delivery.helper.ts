import { fetch } from 'undici';
import {
  OutboundAgentFactory,
  OutboundTlsOptions,
} from '../../integrations/outbound/outbound-agent.factory';
import { SiemDestinationType } from './dto/siem.dto';

const DATADOG_DEFAULT_SITE = 'datadoghq.com';

export function buildSiemRequest(
  type: SiemDestinationType,
  config: Record<string, any>,
  secrets: Record<string, string>,
  events: Array<Record<string, any>>,
): {
  url: string;
  headers: Record<string, string>;
  body: string;
  tls?: OutboundTlsOptions;
} {
  if (type === 'splunk_hec') {
    const baseUrl = String(config.url ?? '').trim();
    const token = secrets.token ?? '';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (token) {
      headers['Authorization'] = `Splunk ${token}`;
    }
    if (config.channelId) {
      headers['X-Splunk-Request-Channel'] = String(config.channelId);
    }

    const body = events
      .map((evt) =>
        JSON.stringify({
          time: Math.floor(new Date(evt.createdAt ?? Date.now()).getTime() / 1000),
          host: config.host || 'docmost',
          source: config.source || 'docmost',
          sourcetype: config.sourcetype || '_json',
          ...(config.index ? { index: config.index } : {}),
          event: evt,
        }),
      )
      .join('\n');

    return {
      url: baseUrl,
      headers,
      body,
      tls:
        config.tls?.rejectUnauthorized === false
          ? { rejectUnauthorized: false }
          : undefined,
    };
  }

  if (type === 'datadog') {
    const site = String(config.site || DATADOG_DEFAULT_SITE)
      .replace(/^https?:\/\//, '')
      .replace(/\/.*$/, '');
    const url = `https://http-intake.logs.${site}/api/v2/logs`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'DD-API-KEY': secrets.apiKey ?? '',
    };
    const payload = events.map((evt) => ({
      ddsource: 'docmost',
      service: config.service || 'docmost',
      ...(config.tags ? { ddtags: String(config.tags) } : {}),
      message: evt,
      status: 'info',
    }));

    return {
      url,
      headers,
      body: JSON.stringify(payload),
    };
  }

  // Generic HTTP destination
  const url = String(config.url ?? '').trim();
  const headers: Record<string, string> = {
    'Content-Type':
      config.format === 'ndjson' ? 'application/x-ndjson' : 'application/json',
  };
  if (secrets.token) {
    const headerName = String(config.authHeaderName || 'Authorization').trim();
    const prefix = String(config.authHeaderPrefix ?? 'Bearer').trim();
    headers[headerName] = prefix ? `${prefix} ${secrets.token}` : secrets.token;
  }

  const body =
    config.format === 'ndjson'
      ? events.map((evt) => JSON.stringify(evt)).join('\n')
      : JSON.stringify({ events });

  return {
    url,
    headers,
    body,
    tls:
      config.tls?.rejectUnauthorized === false
        ? { rejectUnauthorized: false }
        : undefined,
  };
}

export async function deliverSiemPayload(opts: {
  outboundAgentFactory: OutboundAgentFactory;
  type: SiemDestinationType;
  config: Record<string, any>;
  secrets: Record<string, string>;
  events: Array<Record<string, any>>;
}): Promise<{ delivered: boolean; statusCode?: number; error?: string }> {
  const req = buildSiemRequest(
    opts.type,
    opts.config,
    opts.secrets,
    opts.events,
  );

  let lease;
  try {
    lease = await opts.outboundAgentFactory.lease(req.url, req.tls, {
      viaProxy: true,
    });
    const response = await fetch(req.url, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      dispatcher: lease.dispatcher,
    });

    if (!response.ok) {
      const snippet = (await response.text().catch(() => '')).slice(0, 300);
      return {
        delivered: false,
        statusCode: response.status,
        error: `HTTP ${response.status}${snippet ? `: ${snippet}` : ''}`,
      };
    }

    return { delivered: true, statusCode: response.status };
  } catch (err: any) {
    return {
      delivered: false,
      error: err?.message || 'Failed to deliver SIEM event',
    };
  } finally {
    if (lease) {
      await lease.release().catch(() => undefined);
    }
  }
}
