import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { ApiKeyScope } from '../../common/decorators/api-key-scope.decorator';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { OAuthScope } from '../../common/decorators/oauth-scope.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { McpAuthExceptionFilter } from './mcp-auth.filter';
import { McpService } from './mcp.service';

@UseFilters(McpAuthExceptionFilter)
@UseGuards(JwtAuthGuard)
@Controller('mcp')
export class McpController {
  constructor(private readonly mcpService: McpService) {}

  @ApiKeyScope('read')
  @OAuthScope('read')
  @SkipTransform()
  @HttpCode(HttpStatus.OK)
  @Post()
  async handlePost(
    @Body() body: any,
    @Req() req: any,
    @Res({ passthrough: true }) res: FastifyReply,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    this.mcpService.assertMcpAccess(workspace, req.user);

    // JSON-RPC notifications (no id) expect 202 Accepted with empty body per MCP Streamable HTTP spec.
    if (body && typeof body === 'object' && !Array.isArray(body) && body.id === undefined) {
      await this.mcpService.handleNotification(body);
      res.status(HttpStatus.ACCEPTED);
      return '';
    }

    if (Array.isArray(body)) {
      const results = await Promise.all(
        body.map((msg) => this.mcpService.handleRpc(msg, req.user, user, workspace)),
      );
      return results.filter(Boolean);
    }

    return this.mcpService.handleRpc(body, req.user, user, workspace);
  }

  @ApiKeyScope('read')
  @OAuthScope('read')
  @SkipTransform()
  @Get()
  async handleGet(
    @Req() req: any,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    this.mcpService.assertMcpAccess(workspace, req.user);
    return res.status(HttpStatus.METHOD_NOT_ALLOWED).send({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed. Use POST /mcp.' },
      id: null,
    });
  }
}
