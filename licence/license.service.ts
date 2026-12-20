import { Injectable } from '@nestjs/common';
import {
  getLocalEnterpriseFeatures,
  hasLocalEnterpriseFeature,
} from './feature-registry';

/**
 * Local self-hosted license implementation.
 *
 * Upstream core resolves this service dynamically through
 * `integrations/environment/license-check.service.ts` (`require('../../ee/licence/license.service')`).
 * Without it every `hasFeature()` gate in core returns `false`, which contradicts
 * the features this build actually ships and exposes to the client.
 *
 * This implementation reports the always-on local enterprise feature set and
 * never imposes seat limits or license expiry.
 */
@Injectable()
export class LicenseService {
  isValidEELicense(_licenseKey?: string): boolean {
    return true;
  }

  hasFeature(
    _licenseKey: string | undefined,
    feature: string,
    _plan?: string | null,
  ): boolean {
    return hasLocalEnterpriseFeature(feature);
  }

  getFeatures(_licenseKey?: string): string[] {
    return getLocalEnterpriseFeatures();
  }

  getHardSeatLimit(_licenseKey?: string): number | null {
    return null;
  }

  getLicenseType(_licenseKey?: string): string | null {
    return null;
  }

  async refreshSeatUsage(_licenseKey?: string): Promise<void> {
    return;
  }
}
