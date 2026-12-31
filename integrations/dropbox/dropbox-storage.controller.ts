import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { AuthUser } from '../../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../../common/decorators/auth-workspace.decorator';
import { IntegrationAccessService } from '../../../core/integration/integration-access.service';
import { toStorageHttpError } from '../shared/storage-errors';
import { StorageBytes } from '../shared/storage.types';
import { DropboxService } from './dropbox.service';
import {
  DropboxChildrenDto,
  DropboxItemDto,
  DropboxResolveDto,
  DropboxSearchDto,
} from './dropbox-storage.dto';

/**
 * The file browser in apps/client/src/features/cloud-storage calls
 * `/integrations/dropbox/<action>` and reads a `code` off every failure.
 */
@Controller('integrations/dropbox')
export class DropboxStorageController {
  constructor(
    private readonly accessService: IntegrationAccessService,
    private readonly dropboxService: DropboxService,
  ) {}

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('resolve')
  async resolve(
    @Body() dto: DropboxResolveDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.run(user, workspace, (token) =>
      this.dropboxService.resolve(token, dto.url),
    );
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('item')
  async item(
    @Body() dto: DropboxItemDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.run(user, workspace, (token) =>
      this.dropboxService.item(token, dto.itemId),
    );
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('children')
  async children(
    @Body() dto: DropboxChildrenDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.run(user, workspace, (token) =>
      this.dropboxService.children(token, dto.folderId, dto.cursor),
    );
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('search')
  async search(
    @Body() dto: DropboxSearchDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.run(user, workspace, (token) =>
      this.dropboxService.search(token, dto.query, dto.cursor),
    );
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('preview')
  async preview(
    @Body() dto: DropboxItemDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.run(user, workspace, (token) =>
      this.dropboxService.preview(token, dto.itemId),
    );
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('content')
  async content(
    @Body() dto: DropboxItemDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
    @Res() res: FastifyReply,
  ) {
    try {
      const bytes = await this.withAccess(user, workspace, (token) =>
        this.dropboxService.content(token, dto.itemId),
      );
      return sendBytes(res, bytes);
    } catch (error) {
      throw toStorageHttpError(error);
    }
  }

  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  @Post('thumbnail')
  async thumbnail(
    @Body() dto: DropboxItemDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
    @Res() res: FastifyReply,
  ) {
    try {
      const bytes = await this.withAccess(user, workspace, (token) =>
        this.dropboxService.thumbnail(token, dto.itemId),
      );
      return sendBytes(res, bytes);
    } catch (error) {
      throw toStorageHttpError(error);
    }
  }

  private async run<T>(
    user: User,
    workspace: Workspace,
    action: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.withAccess(user, workspace, action);
    } catch (error) {
      throw toStorageHttpError(error);
    }
  }

  // Each member browses their own Dropbox: the connection is per user.
  private async withAccess<T>(
    user: User,
    workspace: Workspace,
    action: (accessToken: string) => Promise<T>,
  ): Promise<T> {
    const access = await this.accessService.getUserAccess(
      'dropbox',
      user.id,
      workspace.id,
    );
    return action(access.accessToken);
  }
}

function sendBytes(res: FastifyReply, bytes: StorageBytes) {
  res.header('Content-Type', bytes.contentType);
  res.header('Content-Length', String(bytes.bytes.byteLength));
  res.header('Content-Disposition', 'inline');
  // Bytes are per-member and short-lived; never let a shared cache keep them.
  res.header('Cache-Control', 'private, max-age=60');
  return res.send(bytes.bytes);
}
