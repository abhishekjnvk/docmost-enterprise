import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  CreateSiemDestinationDto,
  SiemDestinationIdDto,
  TestSiemDestinationDto,
  UpdateSiemDestinationDto,
} from './dto/siem.dto';
import { SiemService } from './siem.service';

@UseGuards(JwtAuthGuard)
@RequireSessionAuth()
@Controller('siem/destinations')
export class SiemController {
  constructor(private readonly siemService: SiemService) {}

  @HttpCode(HttpStatus.OK)
  @Post()
  async list(
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.siemService.listDestinations(user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('create')
  async create(
    @Body() dto: CreateSiemDestinationDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.siemService.createDestination(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('update')
  async update(
    @Body() dto: UpdateSiemDestinationDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.siemService.updateDestination(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('delete')
  async remove(
    @Body() dto: SiemDestinationIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.siemService.deleteDestination(
      dto.destinationId,
      user,
      workspace,
    );
  }

  @Throttle({ 'siem-test': { limit: 10, ttl: 60000 } })
  @HttpCode(HttpStatus.OK)
  @Post('test')
  async test(
    @Body() dto: TestSiemDestinationDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.siemService.testDestination(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('retry')
  async retry(
    @Body() dto: SiemDestinationIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.siemService.retryDestination(
      dto.destinationId,
      user,
      workspace,
    );
  }
}
