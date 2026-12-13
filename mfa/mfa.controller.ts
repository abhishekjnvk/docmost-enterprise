import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { SkipThrottle, ThrottlerGuard } from '@nestjs/throttler';
import {
  ALL_NAMED_THROTTLERS_SKIPPED,
  AUTH_THROTTLER,
} from '../../integrations/throttle/throttler-names';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  MfaEnableDto,
  MfaPasswordConfirmDto,
  MfaSetupDto,
  MfaVerifyDto,
} from './dto/mfa.dto';
import { MfaService } from './services/mfa.service';

@UseGuards(JwtAuthGuard)
@Controller('mfa')
export class MfaController {
  constructor(private readonly mfaService: MfaService) {}

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('status')
  async status(
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.mfaService.getStatus(user, workspace);
  }

  @Public()
  @SkipThrottle({ ...ALL_NAMED_THROTTLERS_SKIPPED, [AUTH_THROTTLER]: false })
  @UseGuards(ThrottlerGuard)
  @HttpCode(HttpStatus.OK)
  @Post('setup')
  async setup(
    @Body() _dto: MfaSetupDto,
    @Req() req: FastifyRequest,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.mfaService.setup(req, workspace);
  }

  @Public()
  @SkipThrottle({ ...ALL_NAMED_THROTTLERS_SKIPPED, [AUTH_THROTTLER]: false })
  @UseGuards(ThrottlerGuard)
  @HttpCode(HttpStatus.OK)
  @Post('enable')
  async enable(
    @Body() dto: MfaEnableDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.mfaService.enable(req, res, workspace, dto.verificationCode);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('disable')
  async disable(
    @Body() dto: MfaPasswordConfirmDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.mfaService.disable(user, workspace, dto.confirmPassword);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('generate-backup-codes')
  async generateBackupCodes(
    @Body() dto: MfaPasswordConfirmDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.mfaService.generateBackupCodes(
      user,
      workspace,
      dto.confirmPassword,
    );
  }

  @Public()
  @SkipThrottle({ ...ALL_NAMED_THROTTLERS_SKIPPED, [AUTH_THROTTLER]: false })
  @UseGuards(ThrottlerGuard)
  @HttpCode(HttpStatus.OK)
  @Post('verify')
  async verify(
    @Body() dto: MfaVerifyDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.mfaService.verifyChallenge(req, res, workspace, dto.code);
  }

  @Public()
  @SkipThrottle({ ...ALL_NAMED_THROTTLERS_SKIPPED, [AUTH_THROTTLER]: false })
  @UseGuards(ThrottlerGuard)
  @HttpCode(HttpStatus.OK)
  @Post('validate-access')
  async validateAccess(
    @Req() req: FastifyRequest,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.mfaService.validateAccess(req, workspace);
  }
}
