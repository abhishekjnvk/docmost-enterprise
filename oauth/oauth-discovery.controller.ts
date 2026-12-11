import { Controller, Get } from '@nestjs/common';
import { Workspace } from '@docmost/db/types/entity.types';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { OAuthService } from './oauth.service';

@Public()
@Controller('.well-known')
export class OAuthDiscoveryController {
  constructor(private readonly oauthService: OAuthService) {}

  @SkipTransform()
  @Get('oauth-authorization-server')
  authorizationServerMetadata(@AuthWorkspace() workspace: Workspace) {
    return this.oauthService.getAuthorizationServerMetadata(workspace);
  }

  @SkipTransform()
  @Get('oauth-protected-resource')
  protectedResourceMetadata(@AuthWorkspace() workspace: Workspace) {
    return this.oauthService.getProtectedResourceMetadata(workspace, false);
  }

  @SkipTransform()
  @Get('oauth-protected-resource/mcp')
  protectedMcpResourceMetadata(@AuthWorkspace() workspace: Workspace) {
    return this.oauthService.getProtectedResourceMetadata(workspace, true);
  }
}
