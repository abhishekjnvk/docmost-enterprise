import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectKysely } from 'nestjs-kysely';
import { KyselyDB } from '@docmost/db/types/kysely.types';
import { UserRepo } from '@docmost/db/repos/user/user.repo';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { FastifyReply, FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import * as QRCode from 'qrcode';
import { AuditEvent, AuditResource } from '../../../common/events/audit-events';
import { Feature } from '../../../common/features';
import {
  comparePasswordHash,
  extractBearerTokenFromHeader,
  isUserDisabled,
} from '../../../common/helpers';
import {
  AUDIT_SERVICE,
  IAuditService,
} from '../../../integrations/audit/audit.service';
import {
  EncryptionPurpose,
  EncryptionService,
} from '../../../integrations/encryption/encryption.service';
import { EnvironmentService } from '../../../integrations/environment/environment.service';
import { LicenseCheckService } from '../../../integrations/environment/license-check.service';
import { throwIfEmailNotVerified } from '../../../core/auth/auth.util';
import {
  JwtMfaTokenPayload,
  JwtPayload,
  JwtType,
} from '../../../core/auth/dto/jwt-payload';
import { LoginDto } from '../../../core/auth/dto/login.dto';
import { TokenService } from '../../../core/auth/services/token.service';
import { SessionService } from '../../../core/session/session.service';

const BACKUP_CODE_COUNT = 10;

// Identity-provider backed sign-ins that delegate MFA to the provider.
const FEDERATED_SSO_SOURCES = ['saml', 'oidc', 'google'] as const;

@Injectable()
export class MfaService {
  constructor(
    @InjectKysely() private readonly db: KyselyDB,
    private readonly userRepo: UserRepo,
    private readonly tokenService: TokenService,
    private readonly sessionService: SessionService,
    private readonly jwtService: JwtService,
    private readonly environmentService: EnvironmentService,
    private readonly encryptionService: EncryptionService,
    private readonly licenseCheckService: LicenseCheckService,
    @Inject(AUDIT_SERVICE) private readonly auditService: IAuditService,
  ) {}

  private isEnabled(_workspace?: Workspace | null): boolean {
    return true;
  }

  private ensureEnabled(workspace: Workspace): void {
    if (!this.isEnabled(workspace)) {
      throw new ForbiddenException('This feature requires a valid license');
    }
  }

  private encryptSecret(secret: string): string {
    return this.encryptionService.encrypt(
      secret,
      EncryptionPurpose.INTEGRATION_TOKENS,
    );
  }

  private decryptSecret(stored: string | null | undefined): string | null {
    if (!stored) return null;
    try {
      return this.encryptionService.decrypt(
        stored,
        EncryptionPurpose.INTEGRATION_TOKENS,
      );
    } catch {
      return stored;
    }
  }

  private hashBackupCode(code: string): string {
    const normalized = code.replace(/[\s-]/g, '').toUpperCase();
    return createHash('sha256').update(normalized).digest('hex');
  }

  private generateBackupCodePair(): {
    plain: string[];
    hashed: string[];
  } {
    const plain: string[] = [];
    const hashed: string[] = [];
    for (let i = 0; i < BACKUP_CODE_COUNT; i++) {
      const code = randomBytes(4).toString('hex').toUpperCase();
      plain.push(code);
      hashed.push(this.hashBackupCode(code));
    }
    return { plain, hashed };
  }

  private setAuthCookie(res: FastifyReply, token: string): void {
    res.setCookie('authToken', token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      expires: this.environmentService.getCookieExpiresIn(),
      secure: this.environmentService.isHttps(),
    });
  }

  private setMfaCookie(res: FastifyReply, token: string): void {
    res.setCookie('mfaToken', token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      expires: new Date(Date.now() + 5 * 60 * 1000),
      secure: this.environmentService.isHttps(),
    });
  }

  private clearMfaCookie(res: FastifyReply): void {
    res.clearCookie('mfaToken', { path: '/' });
  }

  async resolveTransferContext(
    req: FastifyRequest,
    workspace: Workspace,
  ): Promise<{ user: User; isTransferToken: boolean } | null> {
    const authUser = (req as any).user?.user as User | undefined;
    if (authUser) {
      return { user: authUser, isTransferToken: false };
    }

    const rawAuthToken =
      (req as any).cookies?.authToken ||
      (req?.headers ? extractBearerTokenFromHeader(req) : undefined);
    if (rawAuthToken) {
      try {
        const payload = await this.jwtService.verifyAsync<JwtPayload>(
          rawAuthToken,
          { secret: this.environmentService.getAppSecret() },
        );
        if (
          payload?.type === JwtType.ACCESS &&
          payload.workspaceId === workspace.id
        ) {
          let sessionValid = true;
          if (payload.sessionId) {
            const session = await this.db
              .selectFrom('userSessions')
              .select(['id', 'userId', 'workspaceId', 'expiresAt', 'revokedAt'])
              .where('id', '=', payload.sessionId)
              .executeTakeFirst();
            if (
              !session ||
              session.userId !== payload.sub ||
              session.workspaceId !== workspace.id ||
              session.revokedAt !== null ||
              new Date(session.expiresAt) <= new Date()
            ) {
              sessionValid = false;
            }
          }
          if (sessionValid) {
            const user = await this.userRepo.findById(
              payload.sub,
              workspace.id,
              { includeUserMfa: true },
            );
            if (user && !isUserDisabled(user)) {
              return { user, isTransferToken: false };
            }
          }
        }
      } catch {
        // Fall through to mfaToken cookie check.
      }
    }

    const rawMfaToken = (req as any).cookies?.mfaToken;
    if (!rawMfaToken) {
      return null;
    }

    try {
      const payload = await this.jwtService.verifyAsync<JwtMfaTokenPayload>(
        rawMfaToken,
        { secret: this.environmentService.getAppSecret() },
      );
      if (
        payload?.type !== JwtType.MFA_TOKEN ||
        payload.workspaceId !== workspace.id
      ) {
        return null;
      }
      const user = await this.userRepo.findById(payload.sub, workspace.id, {
        includeUserMfa: true,
      });
      if (!user || isUserDisabled(user)) {
        return null;
      }
      return { user, isTransferToken: true };
    } catch {
      return null;
    }
  }

  /**
   * Called dynamically by core AuthController.login().
   */
  async checkMfaRequirements(
    loginInput: LoginDto,
    workspace: Workspace,
    res: FastifyReply,
  ): Promise<{
    userHasMfa: boolean;
    requiresMfaSetup: boolean;
    isMfaEnforced?: boolean;
    authToken?: string;
  } | null> {
    if (!this.isEnabled(workspace)) {
      return null;
    }

    const user = await this.userRepo.findByEmail(loginInput.email, workspace.id, {
      includePassword: true,
      includeUserMfa: true,
    });

    const errorMessage = 'Email or password does not match';
    if (!user || isUserDisabled(user)) {
      throw new UnauthorizedException(errorMessage);
    }

    const isPasswordMatch = await comparePasswordHash(
      loginInput.password,
      user.password,
    );
    if (!isPasswordMatch) {
      await this.auditService.logWithContext(
        {
          event: AuditEvent.USER_LOGIN_FAILED,
          resourceType: AuditResource.USER,
          resourceId: user.id,
          metadata: { reason: 'invalid_password' },
        },
        {
          workspaceId: workspace.id,
          actorId: user.id,
          actorType: 'user',
        },
      );
      throw new UnauthorizedException(errorMessage);
    }

    throwIfEmailNotVerified({
      isCloud: this.environmentService.isCloud(),
      emailVerifiedAt: user.emailVerifiedAt,
      email: user.email,
      workspaceId: workspace.id,
      appSecret: this.environmentService.getAppSecret(),
    });

    const userHasMfa = Boolean((user as any).mfa?.isEnabled);
    const requiresMfaSetup = !userHasMfa && Boolean(workspace.enforceMfa);

    if (userHasMfa || requiresMfaSetup) {
      const mfaToken = await this.tokenService.generateMfaToken(
        user,
        workspace.id,
      );
      this.setMfaCookie(res, mfaToken);
      return {
        userHasMfa,
        requiresMfaSetup,
        isMfaEnforced: Boolean(workspace.enforceMfa),
      };
    }

    await this.userRepo.updateLastLogin(user.id, workspace.id);
    this.auditService.setActorId(user.id);
    await this.auditService.log({
      event: AuditEvent.USER_LOGIN,
      resourceType: AuditResource.USER,
      resourceId: user.id,
      metadata: { source: 'password' },
    });

    const authToken = await this.sessionService.createSessionAndToken(user);
    return {
      userHasMfa: false,
      requiresMfaSetup: false,
      isMfaEnforced: false,
      authToken,
    };
  }

  async issueSsoMfaChallengeOrSession(
    user: User,
    workspace: Workspace,
    res: FastifyReply,
    source: string,
  ): Promise<{
    requiresMfa: boolean;
    userHasMfa: boolean;
    requiresMfaSetup: boolean;
    isMfaEnforced: boolean;
  }> {
    const mfaRow = await this.db
      .selectFrom('userMfa')
      .select(['isEnabled'])
      .where('userId', '=', user.id)
      .where('workspaceId', '=', workspace.id)
      .executeTakeFirst();

    const mfaFeatureActive = this.isEnabled(workspace);
    // SAML, OIDC and Google sign-ins never ask for a Docmost code nor force a
    // Docmost MFA setup: those accounts rely on the identity provider's MFA.
    // Password and LDAP sign-ins still go through the Docmost challenge.
    const federatedSso = FEDERATED_SSO_SOURCES.some(
      (type) => source === `sso:${type}`,
    );
    const userHasMfa =
      !federatedSso && mfaFeatureActive && Boolean(mfaRow?.isEnabled);
    const requiresMfaSetup =
      !federatedSso &&
      mfaFeatureActive &&
      !userHasMfa &&
      Boolean(workspace.enforceMfa);

    if (userHasMfa || requiresMfaSetup) {
      const mfaToken = await this.tokenService.generateMfaToken(
        user,
        workspace.id,
      );
      this.setMfaCookie(res, mfaToken);
      return {
        requiresMfa: true,
        userHasMfa,
        requiresMfaSetup,
        isMfaEnforced: Boolean(workspace.enforceMfa),
      };
    }

    await this.userRepo.updateLastLogin(user.id, workspace.id);
    await this.auditService.logWithContext(
      {
        event: AuditEvent.USER_LOGIN,
        resourceType: AuditResource.USER,
        resourceId: user.id,
        metadata: { source },
      },
      { workspaceId: workspace.id, actorId: user.id, actorType: 'user' },
    );
    const authToken = await this.sessionService.createSessionAndToken(user);
    this.setAuthCookie(res, authToken);

    return {
      requiresMfa: false,
      userHasMfa: false,
      requiresMfaSetup: false,
      isMfaEnforced: false,
    };
  }

  async getStatus(user: User, workspace: Workspace) {
    this.ensureEnabled(workspace);
    const record = await this.db
      .selectFrom('userMfa')
      .select(['isEnabled', 'method', 'backupCodes'])
      .where('userId', '=', user.id)
      .where('workspaceId', '=', workspace.id)
      .executeTakeFirst();

    return {
      isEnabled: Boolean(record?.isEnabled),
      method: record?.isEnabled ? record.method : null,
      backupCodesCount: record?.backupCodes?.length ?? 0,
    };
  }

  async setup(req: FastifyRequest, workspace: Workspace) {
    this.ensureEnabled(workspace);
    const ctx = await this.resolveTransferContext(req, workspace);
    if (!ctx) {
      throw new UnauthorizedException('Authentication required');
    }

    const secret = new OTPAuth.Secret();
    const totp = new OTPAuth.TOTP({
      issuer: workspace.name || 'Docmost',
      label: ctx.user.email,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret,
    });

    const otpauthUri = totp.toString();
    const qrCode = await QRCode.toDataURL(otpauthUri);
    const encryptedSecret = this.encryptSecret(secret.base32);

    const existing = await this.db
      .selectFrom('userMfa')
      .select(['id', 'isEnabled'])
      .where('userId', '=', ctx.user.id)
      .executeTakeFirst();

    if (existing?.isEnabled) {
      throw new BadRequestException('MFA is already enabled');
    }

    if (existing) {
      await this.db
        .updateTable('userMfa')
        .set({
          method: 'totp',
          secret: encryptedSecret,
          isEnabled: false,
          updatedAt: new Date(),
        })
        .where('id', '=', existing.id)
        .execute();
    } else {
      await this.db
        .insertInto('userMfa')
        .values({
          userId: ctx.user.id,
          workspaceId: workspace.id,
          method: 'totp',
          secret: encryptedSecret,
          isEnabled: false,
        })
        .execute();
    }

    return {
      method: 'totp',
      qrCode,
      manualKey: secret.base32,
    };
  }

  async enable(
    req: FastifyRequest,
    res: FastifyReply,
    workspace: Workspace,
    verificationCode: string,
  ) {
    this.ensureEnabled(workspace);
    const ctx = await this.resolveTransferContext(req, workspace);
    if (!ctx) {
      throw new UnauthorizedException('Authentication required');
    }

    const record = await this.db
      .selectFrom('userMfa')
      .selectAll()
      .where('userId', '=', ctx.user.id)
      .where('workspaceId', '=', workspace.id)
      .executeTakeFirst();

    const secretBase32 = this.decryptSecret(record?.secret);
    if (!record || !secretBase32) {
      throw new BadRequestException('MFA setup has not been started');
    }

    const totp = new OTPAuth.TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });

    const delta = totp.validate({ token: verificationCode.trim(), window: 1 });
    if (delta === null) {
      throw new BadRequestException('Invalid verification code');
    }

    const { plain, hashed } = this.generateBackupCodePair();
    await this.db
      .updateTable('userMfa')
      .set({
        isEnabled: true,
        backupCodes: hashed,
        updatedAt: new Date(),
      })
      .where('id', '=', record.id)
      .execute();

    await this.auditService.logWithContext(
      {
        event: AuditEvent.USER_MFA_ENABLED,
        resourceType: AuditResource.USER,
        resourceId: ctx.user.id,
      },
      { workspaceId: workspace.id, actorId: ctx.user.id, actorType: 'user' },
    );

    if (ctx.isTransferToken) {
      await this.userRepo.updateLastLogin(ctx.user.id, workspace.id);
      const authToken = await this.sessionService.createSessionAndToken(
        ctx.user,
      );
      this.setAuthCookie(res, authToken);
      this.clearMfaCookie(res);
    }

    return {
      success: true,
      backupCodes: plain,
    };
  }

  private async verifyConfirmPasswordIfNeeded(
    userId: string,
    workspaceId: string,
    confirmPassword?: string,
  ): Promise<void> {
    const user = await this.userRepo.findById(userId, workspaceId, {
      includePassword: true,
    });
    if (!user) {
      throw new UnauthorizedException();
    }
    if (user.hasGeneratedPassword) {
      return;
    }
    if (!confirmPassword) {
      throw new BadRequestException('Password confirmation is required');
    }
    const valid = await comparePasswordHash(confirmPassword, user.password);
    if (!valid) {
      throw new UnauthorizedException('Incorrect password');
    }
  }

  async disable(
    user: User,
    workspace: Workspace,
    confirmPassword?: string,
  ) {
    this.ensureEnabled(workspace);
    await this.verifyConfirmPasswordIfNeeded(
      user.id,
      workspace.id,
      confirmPassword,
    );

    await this.db
      .deleteFrom('userMfa')
      .where('userId', '=', user.id)
      .where('workspaceId', '=', workspace.id)
      .execute();

    await this.auditService.log({
      event: AuditEvent.USER_MFA_DISABLED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
    });

    return { success: true };
  }

  async generateBackupCodes(
    user: User,
    workspace: Workspace,
    confirmPassword?: string,
  ) {
    this.ensureEnabled(workspace);
    await this.verifyConfirmPasswordIfNeeded(
      user.id,
      workspace.id,
      confirmPassword,
    );

    const existing = await this.db
      .selectFrom('userMfa')
      .select(['id', 'isEnabled'])
      .where('userId', '=', user.id)
      .where('workspaceId', '=', workspace.id)
      .executeTakeFirst();

    if (!existing?.isEnabled) {
      throw new BadRequestException('MFA is not enabled');
    }

    const { plain, hashed } = this.generateBackupCodePair();
    await this.db
      .updateTable('userMfa')
      .set({
        backupCodes: hashed,
        updatedAt: new Date(),
      })
      .where('id', '=', existing.id)
      .execute();

    await this.auditService.log({
      event: AuditEvent.USER_MFA_BACKUP_CODE_GENERATED,
      resourceType: AuditResource.USER,
      resourceId: user.id,
    });

    return { backupCodes: plain };
  }

  async verifyChallenge(
    req: FastifyRequest,
    res: FastifyReply,
    workspace: Workspace,
    code: string,
  ) {
    this.ensureEnabled(workspace);
    const ctx = await this.resolveTransferContext(req, workspace);
    if (!ctx) {
      throw new UnauthorizedException('MFA session expired or invalid');
    }

    const record = await this.db
      .selectFrom('userMfa')
      .selectAll()
      .where('userId', '=', ctx.user.id)
      .where('workspaceId', '=', workspace.id)
      .where('isEnabled', '=', true)
      .executeTakeFirst();

    const secretBase32 = this.decryptSecret(record?.secret);
    if (!record || !secretBase32) {
      throw new BadRequestException('MFA is not enabled for this user');
    }

    const cleaned = code.trim();
    const totp = new OTPAuth.TOTP({
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: OTPAuth.Secret.fromBase32(secretBase32),
    });

    let verified = totp.validate({ token: cleaned, window: 1 }) !== null;

    if (!verified && Array.isArray(record.backupCodes)) {
      const codeHash = this.hashBackupCode(cleaned);
      const matchIdx = record.backupCodes.indexOf(codeHash);
      if (matchIdx !== -1) {
        verified = true;
        const remaining = record.backupCodes.filter((_, idx) => idx !== matchIdx);
        await this.db
          .updateTable('userMfa')
          .set({ backupCodes: remaining, updatedAt: new Date() })
          .where('id', '=', record.id)
          .execute();
      }
    }

    if (!verified) {
      throw new UnauthorizedException('Invalid MFA verification code');
    }

    await this.userRepo.updateLastLogin(ctx.user.id, workspace.id);
    await this.auditService.logWithContext(
      {
        event: AuditEvent.USER_LOGIN,
        resourceType: AuditResource.USER,
        resourceId: ctx.user.id,
        metadata: { source: 'mfa' },
      },
      { workspaceId: workspace.id, actorId: ctx.user.id, actorType: 'user' },
    );

    const authToken = await this.sessionService.createSessionAndToken(ctx.user);
    this.setAuthCookie(res, authToken);
    this.clearMfaCookie(res);

    return { success: true };
  }

  async validateAccess(req: FastifyRequest, workspace: Workspace) {
    if (!this.isEnabled(workspace)) {
      return { valid: false };
    }
    const rawMfaToken = (req as any).cookies?.mfaToken;
    if (!rawMfaToken) {
      return { valid: false };
    }
    const ctx = await this.resolveTransferContext(req, workspace);
    if (!ctx) {
      return { valid: false };
    }

    const mfaRecord = await this.db
      .selectFrom('userMfa')
      .select(['isEnabled'])
      .where('userId', '=', ctx.user.id)
      .executeTakeFirst();

    const userHasMfa = Boolean(mfaRecord?.isEnabled);
    const requiresMfaSetup = !userHasMfa && Boolean(workspace.enforceMfa);

    return {
      valid: userHasMfa || requiresMfaSetup,
      isTransferToken: ctx.isTransferToken,
      requiresMfaSetup,
      userHasMfa,
      isMfaEnforced: Boolean(workspace.enforceMfa),
    };
  }
}
