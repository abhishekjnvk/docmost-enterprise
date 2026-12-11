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
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { AiAnswersDto, AiGenerateDto } from './dto/ai.dto';
import { AiSearchService } from './services/ai-search.service';
import { AiService } from './services/ai.service';

@UseGuards(JwtAuthGuard)
@RequireSessionAuth()
@Controller('ai')
export class AiController {
  constructor(
    private readonly aiService: AiService,
    private readonly aiSearchService: AiSearchService,
  ) {}

  @HttpCode(HttpStatus.OK)
  @Post('generate')
  async generate(
    @Body() dto: AiGenerateDto,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.aiService.generate(dto, workspace);
  }

  @Post('generate/stream')
  async generateStream(
    @Body() dto: AiGenerateDto,
    @AuthWorkspace() workspace: Workspace,
    @Res() res: FastifyReply,
  ) {
    await this.aiService.generateStream(dto, workspace, res);
  }

  @HttpCode(HttpStatus.OK)
  @Post('vector-cache-hint')
  async vectorCacheHint() {
    return { ok: true };
  }

  @Post('answers')
  async answers(
    @Body() dto: AiAnswersDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
    @Res() res: FastifyReply,
  ) {
    await this.aiSearchService.streamAnswer(dto, user, workspace, res);
  }
}
