import { QueueJob } from '../../../integrations/queue/constants';
import { BaseFormulaRefreshService } from './base-formula-refresh.service';

function buildService(pages: Array<{ pageId: string }>) {
  const chain: any = {
    select: jest.fn(() => chain),
    distinct: jest.fn(() => chain),
    where: jest.fn(() => chain),
    execute: jest.fn(async () => pages),
  };
  const db: any = { selectFrom: jest.fn(() => chain) };
  const queue: any = { add: jest.fn(async () => undefined) };

  return {
    service: new BaseFormulaRefreshService(db, queue),
    db,
    queue,
    chain,
  };
}

describe('BaseFormulaRefreshService', () => {
  it('queues one recompute per base with a clock-reading formula', async () => {
    const { service, db, queue, chain } = buildService([
      { pageId: 'base-1' },
      { pageId: 'base-2' },
    ]);

    const queued = await service.enqueueVolatileBases();

    expect(queued).toBe(2);
    expect(db.selectFrom).toHaveBeenCalledWith('baseProperties');
    expect(chain.distinct).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(queue.add).toHaveBeenCalledWith(
      QueueJob.BASE_FORMULA_REFRESH,
      { pageId: 'base-1' },
      expect.objectContaining({
        jobId: expect.stringMatching(/^base-formula-refresh-base-1-\d{4}-\d{2}-\d{2}$/),
      }),
    );
  });

  it('queues nothing when no formula reads the clock', async () => {
    const { service, queue } = buildService([]);

    await expect(service.enqueueVolatileBases()).resolves.toBe(0);
    expect(queue.add).not.toHaveBeenCalled();
  });
});
