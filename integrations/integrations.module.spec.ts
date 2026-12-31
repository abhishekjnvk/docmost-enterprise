import { IntegrationRegistry } from '../../core/integration/registry/integration-registry';
import { DropboxProvider } from './dropbox/dropbox.provider';
import { GoogleDriveProvider } from './google-drive/google-drive.provider';
import { JiraProvider } from './jira/jira.provider';
import { SlackProvider } from './slack/slack.provider';

/**
 * Registers the enterprise providers exactly as their modules do in
 * onModuleInit, so a duplicated type or a missing definition fails here
 * instead of at boot.
 */
function buildRegistry(cloud = false): IntegrationRegistry {
  const registry = new IntegrationRegistry(cloud);
  const none = {} as any;
  registry.register(new JiraProvider(none, none));
  registry.register(new GoogleDriveProvider(none));
  registry.register(new SlackProvider(none, none));
  registry.register(new DropboxProvider(none));
  return registry;
}

describe('enterprise integration registry', () => {
  it('offers the five providers in the settings list', () => {
    const types = buildRegistry()
      .getAvailableIntegrations()
      .map((definition) => definition.type)
      .sort();
    expect(types).toEqual(['dropbox', 'google_docs', 'jira', 'slack'].sort());
  });

  it('keeps the client-side type names so patterns and icons line up', () => {
    const registry = buildRegistry();
    for (const type of ['jira', 'google_docs', 'slack', 'dropbox']) {
      expect(registry.getProvider(type)?.definition.icon).toBe(type);
    }
  });

  it('gates every provider behind an integrations licence feature', () => {
    for (const definition of buildRegistry().getAvailableIntegrations()) {
      expect(['integrations', 'integrations:advanced']).toContain(
        definition.requiresFeature,
      );
    }
  });

  it('resolves a url to the provider that claims it', () => {
    const registry = buildRegistry();

    expect(
      registry.findUnfurlProvider('https://acme.atlassian.net/browse/ENG-1')
        ?.provider.definition.type,
    ).toBe('jira');
    expect(
      registry.findUnfurlProvider('https://docs.google.com/document/d/abc123')
        ?.patternType,
    ).toBe('google-doc');
    expect(
      registry.findUnfurlProvider(
        'https://acme.slack.com/archives/C0123ABCD/p1738000000123456',
      )?.patternType,
    ).toBe('slack-message');
    expect(
      registry.findUnfurlProvider('https://www.dropbox.com/scl/fi/x/report.pdf')
        ?.patternType,
    ).toBe('dropbox-item');
  });

  it('hides the enterprise providers on cloud builds that lack oauth apps', () => {
    const cloud = buildRegistry(true).getAvailableIntegrations();
    expect(cloud.map((definition) => definition.type)).toEqual([]);
  });

  it('declares the oauth settings each provider needs to install', () => {
    const registry = buildRegistry();
    expect(registry.getProvider('dropbox')?.definition.oauth).toMatchObject({
      clientAuth: 'basic',
      authParams: { token_access_type: 'offline' },
    });
    expect(registry.getProvider('slack')?.definition.oauth).toMatchObject({
      connectionScope: 'workspace',
    });
    expect(registry.getProvider('jira')?.definition.oauth).toMatchObject({
      credentialsKey: 'atlassian',
    });
    expect(registry.getProvider('google_docs')?.definition.oauth).toMatchObject({
      credentialsKey: 'google',
    });
  });
});
