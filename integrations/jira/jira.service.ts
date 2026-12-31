import { Injectable } from '@nestjs/common';
import {
  ProviderAccount,
  ProviderApiError,
  UnfurlForbiddenError,
  UnfurlResult,
} from '../../../core/integration/registry/integration-provider.interface';
import { providerApiFetch } from '../../../core/integration/utils/provider-fetch';
import {
  encodeUnsafeText,
  toProviderAccount,
} from '../../../core/integration/utils/integration.utils';

const ATLASSIAN_API = 'https://api.atlassian.com';
const ISSUE_FIELDS =
  'summary,status,assignee,issuetype,updated,project,priority';

export type JiraResource = {
  id: string;
  url: string;
  name: string;
  scopes: string[];
};

// statusCategory.key is stable across languages, unlike the localized names.
const STATUS_COLORS: Record<string, string> = {
  new: 'blue',
  indeterminate: 'yellow',
  done: 'green',
};

@Injectable()
export class JiraService {
  async getAccessibleResources(accessToken: string): Promise<JiraResource[]> {
    const response = await providerApiFetch(
      'Jira',
      `${ATLASSIAN_API}/oauth/token/accessible-resources`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      },
    );
    const data = await response.json();
    return Array.isArray(data) ? (data as JiraResource[]) : [];
  }

  async getAccount(accessToken: string): Promise<ProviderAccount> {
    const response = await providerApiFetch('Jira', `${ATLASSIAN_API}/me`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
    const data = await response.json();
    return toProviderAccount({
      id: data?.account_id,
      displayName: data?.name,
      username: data?.nickname,
    });
  }

  async unfurlIssue(
    accessToken: string,
    cloudId: string,
    issueKey: string,
    url: string,
  ): Promise<UnfurlResult> {
    const issueUrl = `${ATLASSIAN_API}/ex/jira/${encodeURIComponent(cloudId)}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=${ISSUE_FIELDS}`;
    let data: any;
    try {
      const response = await providerApiFetch('Jira', issueUrl, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });
      data = await response.json();
    } catch (error) {
      // Jira Cloud answers 404 for a site or issue the token cannot see.
      if (error instanceof ProviderApiError && error.status === 404) {
        throw new UnfurlForbiddenError('Jira issue is not accessible');
      }
      throw error;
    }

    const fields = data?.fields ?? {};
    const summary = typeof fields.summary === 'string' ? fields.summary : issueKey;
    const statusName: string | undefined = fields.status?.name;
    const categoryKey: string | undefined = fields.status?.statusCategory?.key;
    const assignee = fields.assignee;
    const projectKey: string | undefined = fields.project?.key;

    return {
      title: encodeUnsafeText(summary),
      ...(projectKey ? { description: encodeUnsafeText(projectKey) } : {}),
      url,
      provider: 'jira',
      ...(statusName ? { status: encodeUnsafeText(statusName) } : {}),
      ...(categoryKey && STATUS_COLORS[categoryKey]
        ? { statusColor: STATUS_COLORS[categoryKey] }
        : {}),
      ...(assignee?.displayName
        ? { author: encodeUnsafeText(String(assignee.displayName)) }
        : {}),
      ...(assignee?.avatarUrls?.['48x48']
        ? { authorAvatarUrl: String(assignee.avatarUrls['48x48']) }
        : {}),
      metadata: {
        issueKey,
        ...(fields.issuetype?.name
          ? { issueType: String(fields.issuetype.name) }
          : {}),
        ...(fields.issuetype?.iconUrl
          ? { issueTypeIconUrl: String(fields.issuetype.iconUrl) }
          : {}),
        ...(fields.updated ? { updatedAt: String(fields.updated) } : {}),
        ...(fields.priority?.name
          ? { priority: String(fields.priority.name) }
          : {}),
      },
    };
  }
}
