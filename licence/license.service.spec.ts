import { Test } from '@nestjs/testing';
import { Feature } from '../../common/features';
import { LicenseCheckService } from '../../integrations/environment/license-check.service';
import { LicenceModule } from './licence.module';
import {
  LicenseService,
  LOCAL_LICENSE_EXPIRES_AT,
  LOCAL_LICENSE_GRACE_ENDS_AT,
  LOCAL_LICENSE_ID,
  LOCAL_LICENSE_SEAT_COUNT,
} from './license.service';
import { getLocalEnterpriseFeatures } from './feature-registry';

describe('LicenseService', () => {
  const service = new LicenseService();

  it('accepts any license key for self-hosted use', () => {
    expect(service.isValidEELicense()).toBe(true);
    expect(service.isValidEELicense('anything')).toBe(true);
  });

  it('enables every locally implemented feature', () => {
    for (const feature of getLocalEnterpriseFeatures()) {
      expect(service.hasFeature(undefined, feature)).toBe(true);
    }
    expect(service.hasFeature(undefined, Feature.PAGE_VERIFICATION)).toBe(true);
    expect(service.hasFeature(undefined, Feature.TEMPLATES)).toBe(true);
  });

  it('rejects features this build does not implement', () => {
    expect(service.hasFeature(undefined, 'feature:not-implemented')).toBe(
      false,
    );
  });

  it('reports the same feature list it gates on', () => {
    const features = service.getFeatures();
    expect(features.length).toBeGreaterThan(0);
    for (const feature of features) {
      expect(service.hasFeature(undefined, feature)).toBe(true);
    }
  });

  it('never imposes seats or a paid tier', () => {
    expect(service.getHardSeatLimit()).toBeNull();
    expect(service.getLicenseType()).toBeNull();
  });

  it('resolves refreshSeatUsage without doing remote work', async () => {
    await expect(service.refreshSeatUsage()).resolves.toBeUndefined();
  });

  describe('the license the settings page reads', () => {
    const workspace = {
      name: 'Engineering',
      createdAt: new Date('2025-02-03T10:00:00.000Z'),
    };

    it('is always the enterprise one', () => {
      expect(service.getLicenseInfo(workspace)).toEqual({
        id: LOCAL_LICENSE_ID,
        customerName: 'Engineering',
        seatCount: LOCAL_LICENSE_SEAT_COUNT,
        licenseType: 'enterprise',
        issuedAt: workspace.createdAt,
        expiresAt: LOCAL_LICENSE_EXPIRES_AT,
        graceEndsAt: LOCAL_LICENSE_GRACE_ENDS_AT,
        trial: false,
        seatLimitExceeded: false,
      });
    });

    it('never expires, so the client never nags about renewal', () => {
      const info = service.getLicenseInfo(workspace);

      expect(info.expiresAt.getTime()).toBeGreaterThan(Date.now());
      expect(info.graceEndsAt.getTime()).toBeGreaterThan(
        info.expiresAt.getTime(),
      );
      expect(info.trial).toBe(false);
      expect(info.seatLimitExceeded).toBe(false);
    });

    it('has a name to show even without a workspace', () => {
      expect(service.getLicenseInfo(null).customerName).toBe(
        'Self-hosted workspace',
      );
      expect(service.getLicenseInfo({ name: '  ', createdAt: null }).customerName).toBe(
        'Self-hosted workspace',
      );
    });

    it('keeps the same license after an activation or a removal', async () => {
      const before = service.getLicenseInfo(workspace);

      expect(service.activateLicense('any-key', workspace)).toEqual(before);
      await service.removeLicense();
      expect(service.getLicenseInfo(workspace)).toEqual(before);
    });
  });

  describe('through the core LicenseCheckService resolver', () => {
    const moduleRef = { get: () => service };
    const environment = { isCloud: () => false } as any;
    const licenseCheck = new LicenseCheckService(moduleRef as any, environment);
    it('lets core feature gates pass for shipped EE features', () => {
      expect(
        licenseCheck.hasFeature(undefined, Feature.PAGE_VERIFICATION, 'free'),
      ).toBe(true);
      expect(licenseCheck.hasFeature(undefined, Feature.SCIM, 'free')).toBe(
        true,
      );
      expect(
        licenseCheck.hasFeature(undefined, Feature.SECURITY_SETTINGS, 'free'),
      ).toBe(true);
    });

    it('exposes the feature list to entitlements and public sharing', () => {
      expect(licenseCheck.resolveFeatures(undefined, 'free')).toEqual(
        getLocalEnterpriseFeatures(),
      );
    });

    it('keeps the free tier and open seats', () => {
      expect(licenseCheck.resolveTier(undefined, 'free')).toBe('free');
      expect(licenseCheck.getHardSeatLimit(undefined)).toBeNull();
    });
  });

  describe('when wired into the Nest container', () => {
    it('resolves LicenseService through the dynamic require used by core', async () => {
      const module = await Test.createTestingModule({
        imports: [LicenceModule],
      }).compile();

      const licenseCheck = new LicenseCheckService(
        module as any,
        {
          isCloud: () => false,
        } as any,
      );

      expect(
        licenseCheck.hasFeature(undefined, Feature.PAGE_VERIFICATION),
      ).toBe(true);
      expect(licenseCheck.hasFeature(undefined, Feature.EXPORT_CONTROLS)).toBe(
        true,
      );
      expect(module.get(LicenseService)).toBeInstanceOf(LicenseService);

      await module.close();
    });
  });
});
