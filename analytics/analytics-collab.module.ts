import { Global, Module } from '@nestjs/common';
import { COLLAB_ANALYTICS_EXTENSION } from '../../collaboration/constants';
import { LicenseService } from '../licence/license.service';
import { AnalyticsCollabExtension } from './analytics-collab.extension';

/**
 * Registers the page view counter as a collaboration extension.
 *
 * Global, because the collaboration gateway picks it up through
 * `COLLAB_ANALYTICS_EXTENSION` from its own module, and because both the API
 * process and the dedicated collaboration process load this module.
 *
 * `LicenseService` is provided here rather than through `LicenceModule` so the
 * collaboration process does not pull in the license HTTP controller.
 */
@Global()
@Module({
  providers: [
    LicenseService,
    {
      provide: COLLAB_ANALYTICS_EXTENSION,
      useClass: AnalyticsCollabExtension,
    },
  ],
  exports: [COLLAB_ANALYTICS_EXTENSION],
})
export class AnalyticsCollabModule {}
