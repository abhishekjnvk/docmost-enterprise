import { Controller, Get, Res } from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { Workspace } from '@docmost/db/types/entity.types';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { OAuthService } from './oauth.service';

@Public()
@Controller('.well-known')
export class OAuthDiscoveryController {
  constructor(private readonly oauthService: OAuthService) {}

  /**
   * Metadata is workspace scoped and changes rarely; caching it saves every MCP
   * client two extra round trips on connect.
   */
  private setCacheHeaders(res: FastifyReply): void {
    res.header('Cache-Control', 'public, max-age=300');
  }

  @SkipTransform()
  @Get('oauth-authorization-server')
  authorizationServerMetadata(
    @AuthWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    this.setCacheHeaders(res);
    return this.oauthService.getAuthorizationServerMetadata(workspace);
  }

  @SkipTransform()
  @Get('oauth-protected-resource')
  protectedResourceMetadata(
    @AuthWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    this.setCacheHeaders(res);
    return this.oauthService.getProtectedResourceMetadata(workspace, false);
  }

  @SkipTransform()
  @Get('oauth-protected-resource/mcp')
  protectedMcpResourceMetadata(
    @AuthWorkspace() workspace: Workspace,
    @Res({ passthrough: true }) res: FastifyReply,
  ) {
    this.setCacheHeaders(res);
    return this.oauthService.getProtectedResourceMetadata(workspace, true);
  }
}
