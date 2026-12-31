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
import { Throttle } from '@nestjs/throttler';
import { FastifyReply, FastifyRequest } from 'fastify';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  OAUTH_AUTHORIZE_THROTTLER,
  OAUTH_REGISTER_THROTTLER,
  OAUTH_TOKEN_THROTTLER,
} from '../../integrations/throttle/throttler-names';
import {
  ApproveAuthorizationDto,
  AuthorizeInfoDto,
  RegisterClientDto,
  RevokeGrantDto,
  RevokeTokenDto,
  TokenRequestDto,
} from './dto/oauth.dto';
import { OAuthService } from './oauth.service';

@UseGuards(JwtAuthGuard)
@Controller('oauth')
export class OAuthController {
  constructor(private readonly oauthService: OAuthService) {}

  @Public()
  @SkipTransform()
  @Throttle({ [OAUTH_REGISTER_THROTTLER]: { limit: 10, ttl: 3_600_000 } })
  @HttpCode(HttpStatus.CREATED)
  @Post('register')
  async register(
    @Body() dto: RegisterClientDto,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.oauthService.registerClient(dto, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('authorize-info')
  async authorizeInfo(
    @Body() dto: AuthorizeInfoDto,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.oauthService.getAuthorizeInfo(dto, workspace);
  }

  @RequireSessionAuth()
  @Throttle({ [OAUTH_AUTHORIZE_THROTTLER]: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('authorize')
  async authorize(
    @Body() dto: ApproveAuthorizationDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.oauthService.approveAuthorization(dto, user, workspace);
  }

  @Public()
  @SkipTransform()
  @Throttle({ [OAUTH_TOKEN_THROTTLER]: { limit: 60, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('token')
  async token(
    @Body() dto: TokenRequestDto,
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    res.header('Cache-Control', 'no-store');
    res.header('Pragma', 'no-cache');
    return this.oauthService.exchangeToken(
      dto,
      req.headers.authorization,
      workspace,
    );
  }

  @Public()
  @SkipTransform()
  @HttpCode(HttpStatus.OK)
  @Post('revoke')
  async revoke(
    @Body() dto: RevokeTokenDto,
    @Res({ passthrough: true }) res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    res.header('Cache-Control', 'no-store');
    res.header('Pragma', 'no-cache');
    await this.oauthService.revokeToken(dto.token, workspace);
    return {};
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('grants')
  async grants(
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.oauthService.listGrants(user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('grants/revoke')
  async revokeGrant(
    @Body() dto: RevokeGrantDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.oauthService.revokeGrant(dto.grantId, user, workspace);
  }
}
