import { Controller, Get, Req, Res } from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { FaviconService } from './favicon.service';

/**
 * Serves the tab icon for the workspace the request's host resolves to.
 *
 * Kept outside the auth guards on purpose: browsers fetch a favicon without any
 * user context. The workspace comes from the same host resolution every public
 * endpoint uses, and the attachment route it redirects to is public too.
 */
@Controller('ee/favicon')
export class FaviconController {
  constructor(private readonly faviconService: FaviconService) {}

  @Get()
  async get(
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
  ) {
    const workspace = (req as any).raw?.workspace ?? (req as any).user?.workspace;

    if (!workspace?.id) {
      return res.header('Cache-Control', 'no-store').code(204).send();
    }

    const iconUrl = await this.faviconService.resolveIconUrl(
      workspace.id,
      workspace.logo,
    );

    if (!iconUrl) {
      // No upload anywhere: answer empty rather than the shipped Docmost mark.
      return res.header('Cache-Control', 'public, max-age=60').code(204).send();
    }

    // The icon is an upload, so a short cache keeps a replaced icon from sticking.
    res.header('Cache-Control', 'public, max-age=300');
    return res.redirect(iconUrl, 302);
  }
}
