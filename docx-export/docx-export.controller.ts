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
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { DocxExportDto } from './dto/docx-export.dto';
import { DocxExportService } from './docx-export.service';

@UseGuards(JwtAuthGuard)
@Controller('docx-export')
export class DocxExportController {
  constructor(private readonly docxExportService: DocxExportService) {}

  @HttpCode(HttpStatus.OK)
  @Post()
  async exportPage(
    @Body() dto: DocxExportDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
    @Res() res: FastifyReply,
  ) {
    const { buffer, fileName } = await this.docxExportService.exportPageToDocx(
      dto.pageId,
      user,
      workspace,
    );

    res.header(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    );
    res.header(
      'Content-Disposition',
      `attachment; filename="${encodeURIComponent(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    return res.send(buffer);
  }
}
