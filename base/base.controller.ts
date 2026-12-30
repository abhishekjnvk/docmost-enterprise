import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FastifyReply } from 'fastify';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { SkipTransform } from '../../common/decorators/skip-transform.decorator';
import { FileInterceptor } from '../../common/interceptors/file.interceptor';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  BasePageIdDto,
  ConvertBaseDto,
  CreateBaseDto,
  CreatePropertyDto,
  CreateRowDto,
  CreateViewDto,
  DeletePropertyDto,
  DeleteRowDto,
  DeleteRowsDto,
  DeleteViewDto,
  ExpandPagesDto,
  ExpandRowsDto,
  ExportCsvDto,
  ListBasesDto,
  ListCalendarRowsDto,
  ListRowsDto,
  ReorderPropertyDto,
  ReorderRowDto,
  RescheduleRowDto,
  RowInfoDto,
  BulkUpdateRowsDto,
  DuplicateRowsDto,
  PasteDto,
  UndoRescheduleDto,
  UpdateBaseDto,
  UpdatePropertyDto,
  UpdateRowDto,
  UpdateViewDto,
  UpdateRelationLinksDto,
  ListRelationRowsDto,
  SuggestRelationRowsDto,
  ResolveRelationRowsDto,
  RelationTargetsDto,
} from './dto/base.dto';
import { BaseService } from './services/base.service';
import { BasePropertyService } from './services/base-property.service';
import { BaseViewService } from './services/base-view.service';
import { BaseRowService } from './services/base-row.service';
import { BaseCsvImportService } from './services/base-csv-import.service';
import { BasePasteService } from './services/base-paste.service';
import { BaseRelationQueryService } from './services/base-relation-query.service';
import { BaseRelationService } from './services/base-relation.service';

@UseGuards(JwtAuthGuard)
@Controller('bases')
export class BaseController {
  constructor(
    private readonly baseService: BaseService,
    private readonly propertyService: BasePropertyService,
    private readonly viewService: BaseViewService,
    private readonly rowService: BaseRowService,
    private readonly csvImportService: BaseCsvImportService,
    private readonly pasteService: BasePasteService,
    private readonly relationService: BaseRelationService,
    private readonly relationQuery: BaseRelationQueryService,
  ) {}

  @HttpCode(HttpStatus.OK)
  @Post()
  async listBases(@Body() dto: ListBasesDto, @AuthUser() user: User) {
    return this.baseService.listBases(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('create')
  async create(
    @Body() dto: CreateBaseDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.baseService.create(dto, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('convert')
  async convert(@Body() dto: ConvertBaseDto, @AuthUser() user: User) {
    return this.baseService.convert(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('info')
  async info(@Body() dto: BasePageIdDto, @AuthUser() user: User) {
    return this.baseService.getInfo(dto.pageId, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('update')
  async update(@Body() dto: UpdateBaseDto, @AuthUser() user: User) {
    return this.baseService.update(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('delete')
  async delete(
    @Body() dto: BasePageIdDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    await this.baseService.delete(dto.pageId, user, workspace);
  }

  @SkipTransform()
  @HttpCode(HttpStatus.OK)
  @Post('export-csv')
  async exportCsv(
    @Body() dto: ExportCsvDto,
    @AuthUser() user: User,
    @Res() res: FastifyReply,
  ) {
    const { csv, fileName } = await this.baseService.exportCsv(dto, user);
    res
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      )
      .send(csv);
  }

  @HttpCode(HttpStatus.OK)
  @Post('import-csv')
  @UseInterceptors(FileInterceptor)
  async importCsv(
    @Req() req: any,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.csvImportService.enqueue(req, user, workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('pages/expand')
  async expandPages(@Body() dto: ExpandPagesDto, @AuthUser() user: User) {
    return this.baseService.expandPages(dto.pageIds, user);
  }

  // --- Properties ---

  @HttpCode(HttpStatus.OK)
  @Post('properties/create')
  async createProperty(
    @Body() dto: CreatePropertyDto,
    @AuthUser() user: User,
  ) {
    return this.propertyService.create(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('properties/update')
  async updateProperty(
    @Body() dto: UpdatePropertyDto,
    @AuthUser() user: User,
  ) {
    return this.propertyService.update(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('properties/delete')
  async deleteProperty(
    @Body() dto: DeletePropertyDto,
    @AuthUser() user: User,
  ) {
    await this.propertyService.delete(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('properties/reorder')
  async reorderProperty(
    @Body() dto: ReorderPropertyDto,
    @AuthUser() user: User,
  ) {
    await this.propertyService.reorder(dto, user);
  }

  // --- Views ---

  @HttpCode(HttpStatus.OK)
  @Post('views')
  async listViews(@Body() dto: BasePageIdDto, @AuthUser() user: User) {
    return this.viewService.list(dto.pageId, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('views/create')
  async createView(@Body() dto: CreateViewDto, @AuthUser() user: User) {
    return this.viewService.create(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('views/update')
  async updateView(@Body() dto: UpdateViewDto, @AuthUser() user: User) {
    return this.viewService.update(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('views/delete')
  async deleteView(@Body() dto: DeleteViewDto, @AuthUser() user: User) {
    await this.viewService.delete(dto, user);
  }

  // --- Rows ---

  @HttpCode(HttpStatus.OK)
  @Post('rows')
  async listRows(@Body() dto: ListRowsDto, @AuthUser() user: User) {
    return this.rowService.list(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/calendar')
  async listCalendarRows(
    @Body() dto: ListCalendarRowsDto,
    @AuthUser() user: User,
  ) {
    return this.rowService.listCalendar(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/info')
  async rowInfo(@Body() dto: RowInfoDto, @AuthUser() user: User) {
    return this.rowService.info(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/expand')
  async expandRows(@Body() dto: ExpandRowsDto, @AuthUser() user: User) {
    return this.rowService.expandRows(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/create')
  async createRow(@Body() dto: CreateRowDto, @AuthUser() user: User) {
    return this.rowService.create(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/update')
  async updateRow(@Body() dto: UpdateRowDto, @AuthUser() user: User) {
    return this.rowService.update(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/reschedule')
  async rescheduleRow(@Body() dto: RescheduleRowDto, @AuthUser() user: User) {
    return this.rowService.reschedule(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/reschedule/undo')
  async undoReschedule(@Body() dto: UndoRescheduleDto, @AuthUser() user: User) {
    return this.rowService.undoReschedule(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/reorder')
  async reorderRow(@Body() dto: ReorderRowDto, @AuthUser() user: User) {
    await this.rowService.reorder(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/delete')
  async deleteRow(@Body() dto: DeleteRowDto, @AuthUser() user: User) {
    await this.rowService.delete(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('rows/delete-many')
  async deleteManyRows(@Body() dto: DeleteRowsDto, @AuthUser() user: User) {
    await this.rowService.deleteMany(dto, user);
  }

  /** Writes a pasted grid: new columns and choices, then rows, in one go. */
  @HttpCode(HttpStatus.OK)
  @Post('paste')
  async paste(@Body() dto: PasteDto, @AuthUser() user: User) {
    return this.pasteService.paste(dto, user);
  }

  /** Patches many rows at once, for a selection edited together. */
  @HttpCode(HttpStatus.OK)
  @Post('rows/bulk-update')
  async bulkUpdateRows(
    @Body() dto: BulkUpdateRowsDto,
    @AuthUser() user: User,
  ) {
    return this.pasteService.bulkUpdate(dto, user);
  }

  /** Copies rows, cells and all, each copy sitting below its original. */
  @Post('rows/duplicate')
  async duplicateRows(@Body() dto: DuplicateRowsDto, @AuthUser() user: User) {
    return this.pasteService.duplicate(dto, user);
  }

  /** Linked rows of one relation cell, in the order the cell stores them. */
  @HttpCode(HttpStatus.OK)
  @Post('relations')
  async listRelationRows(
    @Body() dto: ListRelationRowsDto,
    @AuthUser() user: User,
  ) {
    return this.relationQuery.list(dto, user);
  }

  /** Rows of the related base the cell does not link to yet. */
  @HttpCode(HttpStatus.OK)
  @Post('relations/suggest')
  async suggestRelationRows(
    @Body() dto: SuggestRelationRowsDto,
    @AuthUser() user: User,
  ) {
    return this.relationQuery.suggest(dto, user);
  }

  /** Titles for linked ids, used by relation filter chips. */
  @HttpCode(HttpStatus.OK)
  @Post('relations/resolve')
  async resolveRelationRows(
    @Body() dto: ResolveRelationRowsDto,
    @AuthUser() user: User,
  ) {
    return this.relationQuery.resolve(dto, user);
  }

  /** Bases the viewer can point a relation property at. */
  @HttpCode(HttpStatus.OK)
  @Post('relations/targets')
  async relationTargets(
    @Body() dto: RelationTargetsDto,
    @AuthUser() user: User,
  ) {
    return this.relationQuery.targets(dto, user);
  }

  /** Adds and removes links of one relation cell. */
  @HttpCode(HttpStatus.OK)
  @Post('relations/update')
  async updateRelationLinks(
    @Body() dto: UpdateRelationLinksDto,
    @AuthUser() user: User,
  ) {
    return this.relationService.updateLinks(dto, user);
  }
}
