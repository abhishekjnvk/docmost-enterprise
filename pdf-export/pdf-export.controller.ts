import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { Public } from '../../common/decorators/public.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { PdfRenderPayloadDto, StartPdfExportDto } from './dto/pdf-export.dto';
import { PdfExportService } from './pdf-export.service';

@UseGuards(JwtAuthGuard)
@Controller('pdf-export')
export class PdfExportController {
  constructor(private readonly pdfExportService: PdfExportService) {}

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('render')
  async render(
    @Body() dto: PdfRenderPayloadDto,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pdfExportService.getRenderData(
      dto.pageId,
      dto.token,
      workspace,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post()
  async createExport(
    @Body() dto: StartPdfExportDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pdfExportService.enqueuePdfExport(dto.pageId, user, workspace);
  }

  @Public()
  @Get('download/:fileTaskId')
  async download(
    @Param('fileTaskId') fileTaskId: string,
    @Query('token') token: string | undefined,
    @AuthUser() user: User | undefined,
    @AuthWorkspace() workspace: Workspace,
    @Res() res: FastifyReply,
  ) {
    const { buffer, fileName } = await this.pdfExportService.downloadExport(
      fileTaskId,
      token,
      user,
      workspace,
    );

    res.header('Content-Type', 'application/pdf');
    res.header(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(fileName)}"`,
    );
    return res.send(buffer);
  }
}
