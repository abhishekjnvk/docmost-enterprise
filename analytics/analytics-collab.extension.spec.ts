const workspaceSettings = { disabled: false };

jest.mock('kysely', () => {
  const actual = jest.requireActual('kysely');
  const execute = jest.fn(async () => ({
    rows: [{ disabled: workspaceSettings.disabled }],
  }));

  return {
    ...actual,
    sql: jest.fn(() => ({ execute })),
  };
});

import { AnalyticsCollabExtension } from './analytics-collab.extension';

describe('AnalyticsCollabExtension', () => {
  const user = { id: 'user-1', workspaceId: 'workspace-1' };
  const page = { id: 'page-1', spaceId: 'space-1', deletedAt: null };

  function build({
    licensed = true,
    disabled = false,
    claimed = 'OK',
  }: { licensed?: boolean; disabled?: boolean; claimed?: string | null } = {}) {
    workspaceSettings.disabled = disabled;

    const values = jest.fn().mockResolvedValue(undefined);
    const insertInto = jest.fn().mockReturnValue({ values });
    const redis = { set: jest.fn().mockResolvedValue(claimed) };
    const license = { hasFeature: jest.fn().mockReturnValue(licensed) };

    const extension = new AnalyticsCollabExtension(
      { insertInto } as any,
      { getOrThrow: () => redis } as any,
      license as any,
    );

    return { extension, insertInto, values, redis, license };
  }

  it('counts a view when a reader opens a page', async () => {
    const { extension, insertInto, values, redis } = build();

    await extension.connected({ context: { user, page } } as any);

    expect(redis.set).toHaveBeenCalledWith(
      'analytics:view:user-1:page-1',
      '1',
      'EX',
      1800,
      'NX',
    );
    expect(insertInto).toHaveBeenCalledWith('pageViews');
    expect(values).toHaveBeenCalledWith({
      workspaceId: 'workspace-1',
      spaceId: 'space-1',
      pageId: 'page-1',
      userId: 'user-1',
    });
  });

  it('counts one view per reader and page inside the window', async () => {
    const { extension, insertInto } = build({ claimed: null });

    await extension.connected({ context: { user, page } } as any);

    expect(insertInto).not.toHaveBeenCalled();
  });

  it('stops counting when analytics is disabled in the workspace', async () => {
    const { extension, insertInto } = build({ disabled: true });

    await extension.connected({ context: { user, page } } as any);

    expect(insertInto).not.toHaveBeenCalled();
  });

  it('stops counting without the analytics license', async () => {
    const { extension, insertInto, license } = build({ licensed: false });

    await extension.connected({ context: { user, page } } as any);

    expect(license.hasFeature).toHaveBeenCalledWith(undefined, 'analytics');
    expect(insertInto).not.toHaveBeenCalled();
  });

  it('ignores a deleted page and an unauthenticated connection', async () => {
    const { extension, insertInto } = build();

    await extension.connected({
      context: { user, page: { ...page, deletedAt: new Date() } },
    } as any);
    await extension.connected({ context: {} } as any);

    expect(insertInto).not.toHaveBeenCalled();
  });

  it('never throws at the connection', async () => {
    const { extension, insertInto } = build();
    insertInto.mockImplementation(() => {
      throw new Error('database is down');
    });

    await expect(
      extension.connected({ context: { user, page } } as any),
    ).resolves.toBeUndefined();
  });
});
