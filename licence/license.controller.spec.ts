import { ForbiddenException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { LicenseController } from './license.controller';
import {
  LicenseService,
  LOCAL_LICENSE_EXPIRES_AT,
  LOCAL_LICENSE_ID,
} from './license.service';

describe('LicenseController', () => {
  const user = { id: 'user-1', role: 'admin', workspaceId: 'workspace-1' };
  const workspace = {
    id: 'workspace-1',
    name: 'Engineering',
    createdAt: new Date('2025-02-03T10:00:00.000Z'),
  } as any;
  async function build() {
    const moduleRef = await Test.createTestingModule({
      controllers: [LicenseController],
      providers: [LicenseService],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    return moduleRef.get(LicenseController);
  }

  it('reports the enterprise license the client expects', async () => {
    const controller = await build();

    const info = await controller.info(user as any, workspace);

    expect(info).toEqual({
      id: LOCAL_LICENSE_ID,
      customerName: 'Engineering',
      seatCount: expect.any(Number),
      licenseType: 'enterprise',
      issuedAt: workspace.createdAt,
      expiresAt: LOCAL_LICENSE_EXPIRES_AT,
      graceEndsAt: expect.any(Date),
      trial: false,
      seatLimitExceeded: false,
    });
    expect(info.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(info.graceEndsAt.getTime()).toBeGreaterThan(info.expiresAt.getTime());
  });

  it('names the workspace, falling back when it has no name', async () => {
    const controller = await build();

    await expect(
      controller.info(user as any, { ...workspace, name: null }),
    ).resolves.toMatchObject({ customerName: 'Self-hosted workspace' });
  });

  it('answers an activation with the same permanent license', async () => {
    const controller = await build();

    await expect(
      controller.activate({ licenseKey: 'anything' }, user as any, workspace),
    ).resolves.toMatchObject({ licenseType: 'enterprise', trial: false });
  });

  it('resolves a removal without taking the license away', async () => {
    const controller = await build();

    await expect(
      controller.remove(user as any, workspace),
    ).resolves.toBeUndefined();
    await expect(controller.info(user as any, workspace)).resolves.toMatchObject(
      { licenseType: 'enterprise' },
    );
  });

  it('answers owners as well as admins', async () => {
    const controller = await build();

    await expect(
      controller.info({ ...user, role: 'owner' } as any, workspace),
    ).resolves.toMatchObject({ licenseType: 'enterprise' });
  });

  it('refuses members, who do not see the license page', async () => {
    const controller = await build();
    const member = { ...user, role: 'member' } as any;

    await expect(controller.info(member, workspace)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(
      controller.activate({ licenseKey: 'anything' }, member, workspace),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(controller.remove(member, workspace)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
