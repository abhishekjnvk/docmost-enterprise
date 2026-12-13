import { Logger, OnModuleDestroy } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { QueueJob, QueueName } from '../../../integrations/queue/constants';
import { BaseConversionService } from '../services/base-conversion.service';
import { BaseFormulaService } from '../services/base-formula.service';
import { BaseCsvImportService } from '../services/base-csv-import.service';

type TypeConversionJob = {
  pageId: string;
  propertyId: string;
  workspaceId: string;
  actorId?: string;
};

type FormulaRecomputeJob = {
  pageId: string;
  workspaceId: string;
  propertyIds?: string[];
  rowIds?: string[];
  timeZone?: string;
};

/**
 * Background half of the bases pipeline: property type conversions and formula
 * recomputes that are too large to run inside a request.
 */
@Processor(QueueName.BASE_QUEUE)
export class BaseQueueProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(BaseQueueProcessor.name);

  constructor(
    private readonly conversionService: BaseConversionService,
    private readonly formulaService: BaseFormulaService,
    private readonly csvImportService: BaseCsvImportService,
  ) {
    super();
  }

  async process(job: Job): Promise<void> {
    switch (job.name) {
      case QueueJob.BASE_TYPE_CONVERSION: {
        const data = job.data as TypeConversionJob;
        await this.conversionService.runPendingConversion(
          data.pageId,
          data.propertyId,
        );
        await this.formulaService.recompute(data.pageId);
        break;
      }

      case QueueJob.BASE_FORMULA_RECOMPUTE: {
        const data = job.data as FormulaRecomputeJob;
        await this.formulaService.recompute(data.pageId, {
          rowIds: data.rowIds,
          timeZone: data.timeZone,
        });
        break;
      }

      case QueueJob.BASE_FORMULA_REFRESH: {
        const data = job.data as FormulaRecomputeJob;
        await this.formulaService.recompute(data.pageId);
        break;
      }

      case QueueJob.BASE_CSV_IMPORT: {
        const data = job.data as { fileTaskId: string };
        await this.csvImportService.runImport(data.fileTaskId);
        break;
      }

      default:
        break;
    }
  }

  @OnWorkerEvent('failed')
  onError(job: Job) {
    this.logger.error(
      `Error processing ${job.name} job. Reason: ${job.failedReason}`,
    );
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
  }
}
