import { Injectable } from '@nestjs/common';
import { Workspace } from '@docmost/db/types/entity.types';
import {
  getLocalEnterpriseFeatures,
  hasLocalEnterpriseFeature,
} from './feature-registry';

/**
 * What the client shows on the license page. The local build ships every
 * enterprise module permanently, so the license it reports is always the same
 * enterprise one and never depends on a stored key.
 */
export type LocalLicenseInfo = {
  id: string;
  customerName: string;
  seatCount: number;
  licenseType: 'enterprise';
  issuedAt: Date;
  expiresAt: Date;
  graceEndsAt: Date;
  trial: boolean;
  seatLimitExceeded: boolean;
};

export const LOCAL_LICENSE_ID = 'local-enterprise';
/** No seat cap is enforced here, so report headroom instead of a limit. */
export const LOCAL_LICENSE_SEAT_COUNT = 10_000;
export const LOCAL_LICENSE_ISSUED_AT = new Date('2024-01-01T00:00:00.000Z');
export const LOCAL_LICENSE_EXPIRES_AT = new Date('2099-12-31T23:59:59.000Z');
export const LOCAL_LICENSE_GRACE_ENDS_AT = new Date('2100-01-30T23:59:59.000Z');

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

  /**
   * The license the settings page reads. It is derived from the workspace so the
   * page has something to name, but its edition and validity never change: this
   * build is the enterprise one.
   */
  getLicenseInfo(workspace?: Pick<Workspace, 'name' | 'createdAt'> | null): LocalLicenseInfo {
    return {
      id: LOCAL_LICENSE_ID,
      customerName: workspace?.name?.trim() || 'Self-hosted workspace',
      seatCount: LOCAL_LICENSE_SEAT_COUNT,
      licenseType: 'enterprise',
      issuedAt: workspace?.createdAt ?? LOCAL_LICENSE_ISSUED_AT,
      expiresAt: LOCAL_LICENSE_EXPIRES_AT,
      graceEndsAt: LOCAL_LICENSE_GRACE_ENDS_AT,
      trial: false,
      seatLimitExceeded: false,
    };
  }

  /**
   * Accepting a key is a no-op on purpose: the feature set is compiled in, so a
   * key can neither add nor remove anything. Reporting the same enterprise
   * license keeps the page honest about what is running.
   */
  activateLicense(
    _licenseKey: string,
    workspace?: Pick<Workspace, 'name' | 'createdAt'> | null,
  ): LocalLicenseInfo {
    return this.getLicenseInfo(workspace);
  }

  /** Nothing to revoke: the local enterprise license cannot be removed. */
  async removeLicense(): Promise<void> {
    return;
  }
}
