import * as OTPAuth from 'otpauth';
import { MfaService } from './services/mfa.service';

describe('MfaService', () => {
  it('sets up TOTP QR code, enables MFA with valid code, and verifies challenge + consumes backup code', async () => {
    let storedRecord: any = null;
    const dbMock: any = {
      selectFrom: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        selectAll: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        executeTakeFirst: jest.fn(async () => storedRecord),
      })),
      insertInto: jest.fn(() => ({
        values: jest.fn((vals: any) => ({
          execute: jest.fn(async () => {
            storedRecord = { id: 'mfa-1', ...vals };
            return [];
          }),
        })),
      })),
      updateTable: jest.fn(() => ({
        set: jest.fn((vals: any) => ({
          where: jest.fn().mockReturnThis(),
          execute: jest.fn(async () => {
            storedRecord = { ...storedRecord, ...vals };
            return [];
          }),
        })),
      })),
    };

    const userRepo: any = {
      findById: jest.fn(async () => ({ id: 'u1', email: 'u@example.com', workspaceId: 'w1' })),
      updateLastLogin: jest.fn(async () => undefined),
    };
    const tokenService: any = {
      generateMfaToken: jest.fn(async () => 'mfa-jwt'),
    };
    const sessionService: any = {
      createSessionAndToken: jest.fn(async () => 'auth-jwt'),
    };
    const jwtService: any = {
      verifyAsync: jest.fn(async () => ({
        sub: 'u1',
        workspaceId: 'w1',
        type: 'mfa_token',
      })),
    };
    const envService: any = {
      getAppSecret: () => 'secret-key-min-32-chars-for-tests-1234',
      getCookieExpiresIn: () => new Date(Date.now() + 60_000),
      isHttps: () => false,
    };

    const mfaService = new MfaService(
      dbMock,
      userRepo,
      tokenService,
      sessionService,
      jwtService,
      envService,
      { encrypt: (v: string) => v, decrypt: (v: string) => v } as any,
      { hasFeature: () => false } as any,
      { log: jest.fn(), logWithContext: jest.fn() } as any,
    );

    const workspace: any = { id: 'w1', name: 'Acme', enforceMfa: true };
    const req: any = { user: { user: { id: 'u1', email: 'u@example.com' } } };
    const res: any = { setCookie: jest.fn(), clearCookie: jest.fn() };

    const setupRes = await mfaService.setup(req, workspace);
    expect(setupRes.method).toBe('totp');
    expect(setupRes.qrCode).toContain('data:image/png;base64,');
    expect(setupRes.manualKey.length).toBeGreaterThan(10);

    const totp = new OTPAuth.TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(setupRes.manualKey),
    });
    const enableRes = await mfaService.enable(req, res, workspace, totp.generate());
    expect(enableRes.success).toBe(true);
    expect(enableRes.backupCodes).toHaveLength(10);
    expect(storedRecord.isEnabled).toBe(true);

    // Challenge via transfer cookie using one backup code
    const transferReq: any = { cookies: { mfaToken: 'mfa-jwt' } };
    const backupCode = enableRes.backupCodes[0];
    const verifyRes = await mfaService.verifyChallenge(
      transferReq,
      res,
      workspace,
      backupCode,
    );
    expect(verifyRes.success).toBe(true);
    expect(res.setCookie).toHaveBeenCalledWith(
      'authToken',
      'auth-jwt',
      expect.any(Object),
    );
    expect(storedRecord.backupCodes).toHaveLength(9);
  });

  it('resolves logged-in session authToken cookie on @Public() setup/enable routes without req.user', async () => {
    let storedRecord: any = null;
    const dbMock: any = {
      selectFrom: jest.fn((table: string) => ({
        select: jest.fn().mockReturnThis(),
        selectAll: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        executeTakeFirst: jest.fn(async () =>
          table === 'userSessions'
            ? {
                id: 'sess-1',
                userId: 'u1',
                workspaceId: 'w1',
                expiresAt: new Date(Date.now() + 60_000),
                revokedAt: null,
              }
            : storedRecord,
        ),
      })),
      insertInto: jest.fn(() => ({
        values: jest.fn((vals: any) => ({
          execute: jest.fn(async () => {
            storedRecord = { id: 'mfa-2', ...vals };
            return [];
          }),
        })),
      })),
      updateTable: jest.fn(() => ({
        set: jest.fn((vals: any) => ({
          where: jest.fn().mockReturnThis(),
          execute: jest.fn(async () => {
            storedRecord = { ...storedRecord, ...vals };
            return [];
          }),
        })),
      })),
    };

    const mfaService = new MfaService(
      dbMock,
      { findById: jest.fn(async () => ({ id: 'u1', email: 'u@example.com', workspaceId: 'w1' })) } as any,
      {} as any,
      {} as any,
      {
        verifyAsync: jest.fn(async () => ({
          sub: 'u1',
          workspaceId: 'w1',
          sessionId: 'sess-1',
          type: 'access',
        })),
      } as any,
      { getAppSecret: () => 'secret-key-min-32-chars-for-tests-1234', isHttps: () => false } as any,
      { encrypt: (v: string) => v, decrypt: (v: string) => v } as any,
      { hasFeature: () => false } as any,
      { logWithContext: jest.fn() } as any,
    );

    const workspace: any = { id: 'w1', name: 'Acme' };
    const req: any = { cookies: { authToken: 'access-jwt' }, headers: {} };
    const res: any = { setCookie: jest.fn(), clearCookie: jest.fn() };

    const setupRes = await mfaService.setup(req, workspace);
    expect(setupRes.method).toBe('totp');
    expect(setupRes.manualKey.length).toBeGreaterThan(10);

    const totp = new OTPAuth.TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(setupRes.manualKey),
    });
    const enableRes = await mfaService.enable(req, res, workspace, totp.generate());
    expect(enableRes.success).toBe(true);
    expect(enableRes.backupCodes).toHaveLength(10);
    expect(res.setCookie).not.toHaveBeenCalled();
  });
});
