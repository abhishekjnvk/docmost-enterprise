import {
  All,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  CreateSsoProviderDto,
  LdapLoginDto,
  OptionalProviderIdDto,
  ProviderIdDto,
  UpdateSsoProviderDto,
} from './dto/sso.dto';
import { SsoService } from './sso.service';

@UseGuards(JwtAuthGuard)
@Controller('sso')
export class SsoController {
  constructor(private readonly ssoService: SsoService) {}

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('info')
  async info(
    @Body() dto: OptionalProviderIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.ssoService.getProviderInfo(dto?.providerId, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('providers')
  async listProviders(
    @Body() pagination: PaginationOptions,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.ssoService.listProviders(pagination, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('create')
  async create(
    @Body() dto: CreateSsoProviderDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.ssoService.createProvider(dto, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('update')
  async update(
    @Body() dto: UpdateSsoProviderDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.ssoService.updateProvider(dto, user, workspace);
  }

  @RequireSessionAuth()
  @HttpCode(HttpStatus.OK)
  @Post('delete')
  async remove(
    @Body() dto: ProviderIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.ssoService.deleteProvider(dto.providerId, user, workspace);
  }

  @Public()
  @Get('google/login')
  async googleLogin(
    @AuthWorkspace() workspace: Workspace,
    @Query('redirect') redirect: string | undefined,
    @Res() res: FastifyReply,
  ) {
    return this.ssoService.initiateLogin({
      type: 'google',
      workspace,
      redirect,
      res,
    });
  }

  @Public()
  @Get('google/signup')
  async googleSignup(
    @AuthWorkspace() workspace: Workspace,
    @Query('redirect') redirect: string | undefined,
    @Res() res: FastifyReply,
  ) {
    return this.ssoService.initiateLogin({
      type: 'google',
      workspace,
      redirect,
      res,
    });
  }

  @Public()
  @Get('google/callback')
  async googleCallback(
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    return this.ssoService.handleCallback({
      type: 'google',
      req,
      res,
      workspace,
    });
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('ldap/:providerId/login')
  async ldapLogin(
    @Param('providerId') providerId: string,
    @Body() dto: LdapLoginDto,
    @AuthWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    return this.ssoService.ldapLogin(providerId, dto, workspace, res);
  }

  @Public()
  @Get(':type/:providerId/login')
  async login(
    @Param('type') type: string,
    @Param('providerId') providerId: string,
    @Query('redirect') redirect: string | undefined,
    @AuthWorkspace() workspace: Workspace,
    @Res() res: FastifyReply,
  ) {
    return this.ssoService.initiateLogin({
      type,
      providerId,
      workspace,
      redirect,
      res,
    });
  }

  @Public()
  @All(':type/:providerId/callback')
  async callback(
    @Param('type') type: string,
    @Param('providerId') providerId: string,
    @AuthWorkspace() workspace: Workspace,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    return this.ssoService.handleCallback({
      type,
      providerId,
      req,
      res,
      workspace,
    });
  }
}
