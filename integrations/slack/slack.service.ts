import { Injectable, Logger } from '@nestjs/common';
import {
  ProviderAccount,
  ProviderApiError,
  TokenInvalidError,
  UnfurlForbiddenError,
  UnfurlResult,
} from '../../../core/integration/registry/integration-provider.interface';
import { providerApiFetch } from '../../../core/integration/utils/provider-fetch';
import { encodeUnsafeText } from '../../../core/integration/utils/integration.utils';
import { IntegrationConnectionRepo } from '../../../core/integration/repos/integration-connection.repo';
import { coalesceText } from '../shared/file-types';

const SLACK_API = 'https://slack.com/api';
const SLACK_TEXT_LIMIT = 600;
// Slack returns up to 200 members per page; three pages cover any channel we card.
const MEMBER_PAGE_LIMIT = 3;

const AUTH_ERRORS = new Set([
  'invalid_auth',
  'not_authed',
  'token_revoked',
  'token_expired',
  'account_inactive',
  'team_disabled',
]);
const FORBIDDEN_ERRORS = new Set([
  'not_in_channel',
  'channel_not_found',
  'is_archived',
  'restricted_action',
  'no_permission',
]);

type SlackChannel = {
  id: string;
  name?: string;
  is_private?: boolean;
  is_im?: boolean;
  is_mpim?: boolean;
  is_archived?: boolean;
  num_members?: number;
  purpose?: { value?: string };
  topic?: { value?: string };
};

type SlackUserProfile = {
  display_name?: string;
  real_name?: string;
  image_48?: string;
};

@Injectable()
export class SlackService {
  private readonly logger = new Logger(SlackService.name);

  constructor(private readonly connectionRepo: IntegrationConnectionRepo) {}

  async getAccount(accessToken: string): Promise<ProviderAccount> {
    const data = await this.call<{
      user_id?: string;
      user?: string;
      team?: string;
      team_id?: string;
    }>('auth.test', accessToken);
    if (!data.user_id) throw new ProviderApiError('Slack', 502, 'no bot user id');
    return {
      id: data.user_id,
      ...(data.user ? { displayName: `@${data.user}` } : {}),
    };
  }

  /** Reads a member's Slack identity out of the OIDC id_token. */
  resolveIdentity(tokenResponse: Record<string, any>): {
    account: ProviderAccount;
    email?: string;
    metadata?: Record<string, unknown>;
  } {
    const claims = decodeJwtPayload(tokenResponse?.id_token);
    if (!claims?.sub) {
      throw new Error('Slack identity response carried no id_token subject');
    }
    const email = typeof claims.email === 'string' ? claims.email : undefined;
    const displayName =
      typeof claims.name === 'string' ? claims.name : undefined;
    return {
      account: {
        id: String(claims.sub),
        ...(displayName ? { displayName } : {}),
        ...(email ? { username: email } : {}),
      },
      ...(email ? { email } : {}),
      metadata: { teamId: claims['https://slack.com/team_id'] ?? null },
    };
  }

  async unfurlMessage(opts: {
    accessToken: string;
    integrationId: string;
    userId: string;
    channel: string;
    ts: string;
    url: string;
    settings: Record<string, any>;
  }): Promise<UnfurlResult> {
    const channel = await this.readableChannel(
      opts.accessToken,
      opts.integrationId,
      opts.userId,
      opts.channel,
    );

    const history = await this.call<{ messages?: any[] }>(
      'conversations.history',
      opts.accessToken,
      {
        channel: opts.channel,
        latest: opts.ts,
        oldest: opts.ts,
        inclusive: 'true',
        limit: '1',
      },
    );
    const message = history.messages?.[0];
    if (!message) {
      throw new UnfurlForbiddenError('Slack message is not accessible');
    }

    const profile = message.user
      ? await this.userProfile(opts.accessToken, message.user)
      : null;
    const author = profile?.display_name || profile?.real_name || message.username;
    const text = coalesceText(message.text, SLACK_TEXT_LIMIT) ?? '';

    return {
      title: `#${channel.name ?? 'channel'}`,
      ...(text ? { description: encodeUnsafeText(text) } : {}),
      url: opts.url,
      provider: 'slack',
      status: `#${channel.name ?? 'channel'}`,
      ...(author ? { author: encodeUnsafeText(String(author)) } : {}),
      ...(profile?.image_48 ? { authorAvatarUrl: profile.image_48 } : {}),
      metadata: {
        type: 'message',
        ts: message.ts ?? opts.ts,
        ...(typeof message.reply_count === 'number'
          ? { replyCount: message.reply_count }
          : {}),
        ...(opts.settings?.teamName
          ? { teamName: String(opts.settings.teamName) }
          : {}),
        channelName: channel.name ?? null,
      },
    };
  }

  async unfurlChannel(opts: {
    accessToken: string;
    integrationId: string;
    userId: string;
    channel: string;
    url: string;
    settings: Record<string, any>;
  }): Promise<UnfurlResult> {
    const channel = await this.readableChannel(
      opts.accessToken,
      opts.integrationId,
      opts.userId,
      opts.channel,
    );

    const purpose =
      coalesceText(channel.purpose?.value, SLACK_TEXT_LIMIT) ??
      coalesceText(channel.topic?.value, SLACK_TEXT_LIMIT);
    const name = channel.name ?? 'channel';

    return {
      title: `#${name}`,
      ...(purpose ? { description: encodeUnsafeText(purpose) } : {}),
      url: opts.url,
      provider: 'slack',
      status:
        typeof channel.num_members === 'number'
          ? `${channel.num_members} members`
          : undefined,
      metadata: {
        type: 'channel',
        channelName: name,
        ...(opts.settings?.teamName
          ? { teamName: String(opts.settings.teamName) }
          : {}),
      },
    };
  }

  /**
   * A workspace bot token can read public channels on its own. A private channel
   * is only safe to card for a member who linked a Slack account that is in it.
   */
  private async readableChannel(
    accessToken: string,
    integrationId: string,
    userId: string,
    channelId: string,
  ): Promise<SlackChannel> {
    const info = await this.call<{ channel?: SlackChannel }>(
      'conversations.info',
      accessToken,
      { channel: channelId },
    );
    const channel = info.channel;
    if (!channel) {
      throw new UnfurlForbiddenError('Slack channel is not accessible');
    }
    if (channel.is_archived) {
      throw new UnfurlForbiddenError('Slack channel is archived');
    }
    if (!channel.is_private && !channel.is_im && !channel.is_mpim) {
      return channel;
    }

    const link = await this.connectionRepo.findByIntegrationAndUser(
      integrationId,
      userId,
    );
    if (!link?.providerUserId) {
      throw new UnfurlForbiddenError(
        'Link your Slack account to preview private channels',
      );
    }
    const members = await this.channelMembers(accessToken, channelId);
    if (!members.has(link.providerUserId)) {
      throw new UnfurlForbiddenError('Not a member of this Slack channel');
    }
    return channel;
  }

  private async channelMembers(
    accessToken: string,
    channelId: string,
  ): Promise<Set<string>> {
    const members = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MEMBER_PAGE_LIMIT; page++) {
      const data = await this.call<{
        members?: string[];
        response_metadata?: { next_cursor?: string };
      }>('conversations.members', accessToken, {
        channel: channelId,
        limit: '200',
        ...(cursor ? { cursor } : {}),
      });
      for (const member of data.members ?? []) members.add(member);
      cursor = data.response_metadata?.next_cursor || undefined;
      if (!cursor) break;
    }
    return members;
  }

  private async userProfile(
    accessToken: string,
    userId: string,
  ): Promise<SlackUserProfile | null> {
    try {
      const data = await this.call<{
        user?: { profile?: SlackUserProfile; real_name?: string; name?: string };
      }>('users.info', accessToken, { user: userId });
      const profile = data.user?.profile ?? {};
      return {
        ...profile,
        display_name: profile.display_name || undefined,
        real_name: profile.real_name || data.user?.real_name || data.user?.name,
      };
    } catch (error) {
      // A card without an author beats no card at all.
      this.logger.debug(`Slack users.info failed: ${(error as Error).message}`);
      return null;
    }
  }

  private async call<T>(
    method: string,
    accessToken: string,
    params: Record<string, string> = {},
  ): Promise<T> {
    const url = new URL(`${SLACK_API}/${method}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) url.searchParams.set(key, value);
    }

    const response = await providerApiFetch('Slack', url.toString(), {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    const data = await response.json();
    if (!data?.ok) {
      throw this.mapError(String(data?.error ?? 'unknown_error'));
    }
    return data as T;
  }

  // Slack reports failures with HTTP 200 and an error string.
  private mapError(error: string): Error {
    if (AUTH_ERRORS.has(error)) {
      return new TokenInvalidError(`Slack API error: ${error}`);
    }
    if (FORBIDDEN_ERRORS.has(error)) {
      return new UnfurlForbiddenError(`Slack API error: ${error}`);
    }
    if (error === 'ratelimited') {
      return new ProviderApiError('Slack', 429, 'ratelimited', 30);
    }
    return new ProviderApiError('Slack', 502, error);
  }
}

function decodeJwtPayload(token: unknown): Record<string, any> | null {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(json);
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}
