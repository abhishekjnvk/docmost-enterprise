import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { User } from '@docmost/db/types/entity.types';
import { ApiKeyScope } from '../../common/decorators/api-key-scope.decorator';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  CreatePagePropertyDto,
  DeletePagePropertyDto,
  PagePropertiesQueryDto,
  ReorderPagePropertyDto,
  UpdatePagePropertyDto,
  UpdatePagePropertyValuesDto,
} from './page-properties.dto';
import { PagePropertiesService } from './page-properties.service';

@UseGuards(JwtAuthGuard)
@Controller('pages/properties')
export class PagePropertiesController {
  constructor(private readonly pagePropertiesService: PagePropertiesService) {}

  /** The panel's read. `permissions.canEdit` gates every control in it. */
  @ApiKeyScope('read')
  @HttpCode(HttpStatus.OK)
  @Post()
  async list(@Body() dto: PagePropertiesQueryDto, @AuthUser() user: User) {
    const { properties, permissions } = await this.pagePropertiesService.list(
      dto,
      user,
    );
    return { properties, permissions: { canEdit: permissions.canEdit } };
  }

  @HttpCode(HttpStatus.OK)
  @Post('create')
  async create(@Body() dto: CreatePagePropertyDto, @AuthUser() user: User) {
    return this.pagePropertiesService.create(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('update')
  async update(@Body() dto: UpdatePagePropertyDto, @AuthUser() user: User) {
    return this.pagePropertiesService.update(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('delete')
  async remove(@Body() dto: DeletePagePropertyDto, @AuthUser() user: User) {
    await this.pagePropertiesService.remove(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('reorder')
  async reorder(@Body() dto: ReorderPagePropertyDto, @AuthUser() user: User) {
    return this.pagePropertiesService.reorder(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('values/update')
  async updateValues(
    @Body() dto: UpdatePagePropertyValuesDto,
    @AuthUser() user: User,
  ) {
    return this.pagePropertiesService.updateValues(dto, user);
  }
}
