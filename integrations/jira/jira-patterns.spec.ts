import { buildJiraPatterns } from './jira-patterns';

function match(patterns: ReturnType<typeof buildJiraPatterns>, url: string) {
  for (const pattern of patterns) {
    const result = url.match(pattern.regex);
    if (result) return { type: pattern.type, match: result };
  }
  return null;
}

describe('jira patterns', () => {
  it('captures the issue key from a cloud browse link', () => {
    const result = match(
      buildJiraPatterns(),
      'https://acme.atlassian.net/browse/ENG-123',
    );
    expect(result).toMatchObject({ type: 'jira-issue' });
    expect(result?.match[1]).toBe('ENG-123');
  });

  it('reads a legacy RapidBoard selected issue', () => {
    const result = match(
      buildJiraPatterns(),
      'https://jira.acme.com/secure/RapidBoard.jspa?rapidView=7&selectedIssue=OPS-9',
    );
    expect(result?.match[1]).toBe('OPS-9');
  });

  it('reads the cloud board query parameter', () => {
    const result = match(
      buildJiraPatterns(),
      'https://acme.atlassian.net/jira/software/projects/ENG/boards/12?selectedIssue=ENG-7',
    );
    expect(result?.match[1]).toBe('ENG-7');
  });

  it('claims a Data Center context path only once the site url is known', () => {
    const url = 'https://jira.acme.com/jira/browse/ENG-4';
    // Host-agnostic patterns expect /browse/ directly after the host.
    expect(match(buildJiraPatterns(), url)).toBeNull();

    const result = match(buildJiraPatterns('https://jira.acme.com/jira'), url);
    expect(result?.match[1]).toBe('ENG-4');
  });

  it('ignores unrelated browse urls on an unknown host', () => {
    expect(
      match(buildJiraPatterns('https://jira.acme.com/jira'), 'https://evil.test/browse/ENG-4'),
    ).toBeNull();
  });
});
