import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { DomainService } from '../../integrations/environment/domain.service';

/**
 * MCP clients discover authorization info from the WWW-Authenticate header
 * of an unauthorized response, so the protected resource metadata url must be
 * advertised on every 401 returned by the MCP endpoint.
 */
@Catch(UnauthorizedException, ForbiddenException)
export class McpAuthExceptionFilter implements ExceptionFilter {
  constructor(private readonly domainService: DomainService) {}

  catch(
    exception: UnauthorizedException | ForbiddenException,
    host: ArgumentsHost,
  ) {
    const http = host.switchToHttp();
    const req = http.getRequest<FastifyRequest>();
    const res = http.getResponse<FastifyReply>();

    if (exception instanceof UnauthorizedException) {
      const base = this.domainService
        .getUrl((req as any).workspace?.hostname)
        .replace(/\/$/, '');
      res.header(
        'WWW-Authenticate',
        `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
      );
    }

    const status = exception.getStatus();
    const response = exception.getResponse();
    return res
      .status(status)
      .send(
        typeof response === 'string'
          ? { statusCode: status, message: response }
          : response,
      );
  }
}
