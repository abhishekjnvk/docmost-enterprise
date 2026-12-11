import { Logger, OnModuleDestroy } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Interval } from '@nestjs/schedule';
import { Job } from 'bullmq';
import { QueueJob, QueueName } from '../../integrations/queue/constants';
import { SiemService } from './siem.service';

@Processor(QueueName.SIEM_QUEUE)
export class SiemQueueProcessor
  extends WorkerHost
  implements OnModuleDestroy
{
  private readonly logger = new Logger(SiemQueueProcessor.name);

  constructor(private readonly siemService: SiemService) {
    super();
  }

  async process(job: Job<any, void>): Promise<void> {
    if (job.name === QueueJob.SIEM_SWEEP) {
      await this.siemService.sweepDueDestinations();
    } else if (job.name === QueueJob.SIEM_DELIVER && job.data?.destinationId) {
      await this.siemService.deliverForDestination(
        job.data.destinationId,
        job.data.expectedVersion,
      );
    }
  }

  @Interval('siem-sweep', 30_000)
  async scheduledSweep(): Promise<void> {
    try {
      await this.siemService.sweepDueDestinations();
    } catch (err) {
      this.logger.warn('Scheduled SIEM sweep failed', err);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
  }
}
