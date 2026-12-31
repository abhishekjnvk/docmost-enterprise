import { Global, Module } from '@nestjs/common';
import { PagePropertyReader } from '../../core/page/page-property-reader';
import { PagePropertiesController } from './page-properties.controller';
import { PagePropertiesService } from './page-properties.service';

/**
 * Global so core's optional `PagePropertyReader` injection (the page info
 * endpoint) resolves without core having to import an enterprise module.
 */
@Global()
@Module({
  controllers: [PagePropertiesController],
  providers: [
    PagePropertiesService,
    { provide: PagePropertyReader, useExisting: PagePropertiesService },
  ],
  exports: [PagePropertiesService, PagePropertyReader],
})
export class PagePropertiesModule {}
