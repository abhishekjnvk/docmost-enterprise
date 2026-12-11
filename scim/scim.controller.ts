import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { Workspace } from '@docmost/db/types/entity.types';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { ScimService } from './scim.service';

@Public()
@UseGuards(JwtAuthGuard)
@Controller('scim/v2')
export class ScimController {
  constructor(private readonly scimService: ScimService) {}

  private sendScim(res: FastifyReply, status: number, payload?: any) {
    res.header('Content-Type', 'application/scim+json');
    if (status === HttpStatus.NO_CONTENT) {
      return res.status(status).send();
    }
    return res.status(status).send(payload);
  }

  @Get('ServiceProviderConfig')
  async serviceProviderConfig(
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    return this.sendScim(
      res,
      HttpStatus.OK,
      this.scimService.getServiceProviderConfig(),
    );
  }

  @Get('ResourceTypes')
  async resourceTypes(
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    return this.sendScim(
      res,
      HttpStatus.OK,
      this.scimService.getResourceTypes(),
    );
  }

  @Get('Schemas')
  async schemas(
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    return this.sendScim(res, HttpStatus.OK, this.scimService.getSchemas());
  }

  @Get('Users')
  async listUsers(
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
    @Query('filter') filter?: string,
    @Query('startIndex') startIndex?: number,
    @Query('count') count?: number,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.listUsers(workspace, {
      filter,
      startIndex,
      count,
    });
    return this.sendScim(res, HttpStatus.OK, data);
  }

  @Get('Users/:id')
  async getUser(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.getUser(id, workspace);
    return this.sendScim(res, HttpStatus.OK, data);
  }

  @Post('Users')
  async createUser(
    @Body() body: Record<string, any>,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.createUser(body, workspace);
    return this.sendScim(res, HttpStatus.CREATED, data);
  }

  @Put('Users/:id')
  async replaceUser(
    @Param('id') id: string,
    @Body() body: Record<string, any>,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.updateUser(id, body, workspace, false);
    return this.sendScim(res, HttpStatus.OK, data);
  }

  @Patch('Users/:id')
  async patchUser(
    @Param('id') id: string,
    @Body() body: Record<string, any>,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.updateUser(id, body, workspace, true);
    return this.sendScim(res, HttpStatus.OK, data);
  }

  @Delete('Users/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteUser(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    await this.scimService.deleteUser(id, workspace);
    return this.sendScim(res, HttpStatus.NO_CONTENT);
  }

  @Get('Groups')
  async listGroups(
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
    @Query('filter') filter?: string,
    @Query('startIndex') startIndex?: number,
    @Query('count') count?: number,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.listGroups(workspace, {
      filter,
      startIndex,
      count,
    });
    return this.sendScim(res, HttpStatus.OK, data);
  }

  @Get('Groups/:id')
  async getGroup(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.getGroup(id, workspace);
    return this.sendScim(res, HttpStatus.OK, data);
  }

  @Post('Groups')
  async createGroup(
    @Body() body: Record<string, any>,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.createGroup(body, workspace);
    return this.sendScim(res, HttpStatus.CREATED, data);
  }

  @Put('Groups/:id')
  async replaceGroup(
    @Param('id') id: string,
    @Body() body: Record<string, any>,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.updateGroup(id, body, workspace, false);
    return this.sendScim(res, HttpStatus.OK, data);
  }

  @Patch('Groups/:id')
  async patchGroup(
    @Param('id') id: string,
    @Body() body: Record<string, any>,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    const data = await this.scimService.updateGroup(id, body, workspace, true);
    return this.sendScim(res, HttpStatus.OK, data);
  }

  @Delete('Groups/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteGroup(
    @Param('id') id: string,
    @Req() req: FastifyRequest,
    @Res() res: FastifyReply,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.scimService.authenticateScimBearer(
      req.headers.authorization,
      workspace,
    );
    await this.scimService.deleteGroup(id, workspace);
    return this.sendScim(res, HttpStatus.NO_CONTENT);
  }
}
