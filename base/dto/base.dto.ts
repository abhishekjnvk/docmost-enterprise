import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  BASE_LIMITS,
  BASE_PROPERTY_TYPES,
  BASE_TEMPLATES,
  BASE_VIEW_TYPES,
  BasePropertyType,
  BaseTemplate,
  BaseViewType,
  FilterNode,
  ViewSortConfig,
} from '../base.types';

export class BasePageIdDto {
  @IsUUID()
  pageId: string;
}

export class CreateBaseDto {
  @IsOptional()
  @IsString()
  @MaxLength(300)
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  icon?: string;

  @IsOptional()
  @IsUUID()
  spaceId?: string;

  @IsOptional()
  @IsUUID()
  pageId?: string;

  @IsOptional()
  @IsUUID()
  parentPageId?: string;

  @IsOptional()
  @IsIn(BASE_TEMPLATES)
  template?: BaseTemplate;
}

export class ConvertBaseDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsIn(BASE_TEMPLATES)
  template?: BaseTemplate;
}

export class UpdateBaseDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  icon?: string;
}

export class ListBasesDto {
  @IsUUID()
  spaceId: string;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class CreatePropertyDto {
  @IsUUID()
  pageId: string;

  @IsString()
  @MaxLength(200)
  name: string;

  @IsIn(BASE_PROPERTY_TYPES)
  type: BasePropertyType;

  @IsOptional()
  @IsObject()
  typeOptions?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class UpdatePropertyDto {
  @IsUUID()
  pageId: string;

  @IsString()
  propertyId: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsIn(BASE_PROPERTY_TYPES)
  type?: BasePropertyType;

  @IsOptional()
  @IsObject()
  typeOptions?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class DeletePropertyDto {
  @IsUUID()
  pageId: string;

  @IsString()
  propertyId: string;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class ReorderPropertyDto {
  @IsUUID()
  pageId: string;

  @IsString()
  propertyId: string;

  @IsString()
  position: string;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class CreateRowDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsObject()
  cells?: Record<string, unknown>;

  @IsOptional()
  @IsUUID()
  afterRowId?: string;

  @IsOptional()
  @IsString()
  position?: string;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class RowInfoDto {
  @IsUUID()
  pageId: string;

  @IsUUID()
  rowId: string;
}

export class UpdateRowDto {
  @IsUUID()
  pageId: string;

  @IsUUID()
  rowId: string;

  @IsObject()
  cells: Record<string, unknown>;

  @IsOptional()
  @IsString()
  position?: string;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class DeleteRowDto {
  @IsUUID()
  pageId: string;

  @IsUUID()
  rowId: string;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class DeleteRowsDto {
  @IsUUID()
  pageId: string;

  @IsArray()
  @IsUUID('all', { each: true })
  rowIds: string[];

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class ReorderRowDto {
  @IsUUID()
  pageId: string;

  @IsUUID()
  rowId: string;

  @IsString()
  position: string;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class ListRowsDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @IsOptional()
  @IsObject()
  filter?: FilterNode;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BASE_LIMITS.sortRules)
  sorts?: ViewSortConfig[];

  @IsOptional()
  @IsString()
  timeZone?: string;

  @IsOptional()
  @IsInt()
  weekStart?: number;

  @IsOptional()
  @IsString()
  today?: string;
}

export class ExpandRowsDto {
  @IsUUID()
  pageId: string;

  @IsArray()
  @IsUUID('all', { each: true })
  rowIds: string[];
}

export class ListCalendarRowsDto {
  @IsUUID()
  pageId: string;

  @IsString()
  propertyId: string;

  @IsString()
  from: string;

  @IsString()
  to: string;

  @IsOptional()
  @IsObject()
  filter?: FilterNode;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(2000)
  limit?: number;

  @IsOptional()
  @IsString()
  timeZone?: string;

  @IsOptional()
  @IsInt()
  weekStart?: number;

  @IsOptional()
  @IsString()
  today?: string;
}

export class CreateViewDto {
  @IsUUID()
  pageId: string;

  @IsString()
  @MaxLength(200)
  name: string;

  @IsOptional()
  @IsIn(BASE_VIEW_TYPES)
  type?: BaseViewType;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;
}

export class UpdateViewDto {
  @IsUUID()
  pageId: string;

  @IsUUID()
  viewId: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsIn(BASE_VIEW_TYPES)
  type?: BaseViewType;

  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  expectedForm?: Record<string, unknown>;

  @IsOptional()
  @IsString()
  position?: string;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class DeleteViewDto {
  @IsUUID()
  pageId: string;

  @IsUUID()
  viewId: string;
}

export class ExpandPagesDto {
  @IsArray()
  @IsUUID('all', { each: true })
  pageIds: string[];
}

export class ExportCsvDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsObject()
  filter?: FilterNode;

  // Visible columns of the exporting view, in display order.
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  propertyIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BASE_LIMITS.sortRules)
  sorts?: ViewSortConfig[];

  @IsOptional()
  @IsString()
  timeZone?: string;

  @IsOptional()
  @IsInt()
  weekStart?: number;

  @IsOptional()
  @IsString()
  today?: string;
}

export class RescheduleRowDto {
  @IsUUID()
  pageId: string;

  @IsUUID()
  viewId: string;

  @IsUUID()
  rowId: string;

  @IsObject()
  cells: Record<string, unknown>;

  @IsString()
  timeZone: string;

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class UndoRescheduleRowItemDto {
  @IsUUID()
  rowId: string;

  @IsObject()
  before: Record<string, unknown>;

  @IsObject()
  after: Record<string, unknown>;
}

export class UndoRescheduleDto {
  @IsUUID()
  pageId: string;

  @IsUUID()
  viewId: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UndoRescheduleRowItemDto)
  rows: UndoRescheduleRowItemDto[];

  @IsOptional()
  @IsString()
  requestId?: string;
}


export class BulkUpdateRowItemDto {
  @IsUUID()
  rowId: string;

  @IsObject()
  cells: Record<string, unknown>;
}

export class BulkUpdateRowsDto {
  @IsUUID()
  pageId: string;

  @IsArray()
  @ArrayNotEmpty()
  @ValidateNested({ each: true })
  @Type(() => BulkUpdateRowItemDto)
  rows: BulkUpdateRowItemDto[];

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class DuplicateRowsDto {
  @IsUUID()
  pageId: string;

  @IsArray()
  @ArrayNotEmpty()
  @IsUUID('all', { each: true })
  rowIds: string[];

  @IsOptional()
  @IsString()
  requestId?: string;
}

/**
 * A block pasted from a spreadsheet or another document, one string per cell.
 * The first row names the columns unless `hasHeader` is false.
 */
export class PasteDto {
  @IsUUID()
  pageId: string;

  @IsArray()
  @ArrayNotEmpty()
  matrix: string[][];

  @IsOptional()
  @IsBoolean()
  hasHeader?: boolean;

  @IsOptional()
  @IsBoolean()
  createProperties?: boolean;

  @IsOptional()
  @IsUUID()
  anchorRowId?: string;

  /** Property ids are nanoids, not UUIDs. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  anchorPropertyId?: string;

  /** The rows a pasted block fills, in view order, before it adds new ones. */
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  targetRowIds?: string[];

  /** The properties the pasted columns map onto, in order. */
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  targetPropertyIds?: string[];

  @IsOptional()
  @IsString()
  requestId?: string;
}

export class RelationPropertyDto {
  @IsUUID()
  pageId: string;

  /** Property ids are nanoids, not UUIDs. */
  @IsString()
  @MaxLength(64)
  propertyId: string;
}

export class ListRelationRowsDto extends RelationPropertyDto {
  @IsUUID()
  rowId: string;

  @IsOptional()
  @IsString()
  query?: string;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class SuggestRelationRowsDto extends RelationPropertyDto {
  @IsOptional()
  @IsUUID()
  rowId?: string;

  @IsOptional()
  @IsString()
  query?: string;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ResolveRelationRowsDto extends RelationPropertyDto {
  @IsArray()
  @ArrayMaxSize(BASE_LIMITS.relationFilterIds)
  @IsUUID(undefined, { each: true })
  rowIds: string[];
}

export class RelationTargetsDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  query?: string;
}

export class UpdateRelationLinksDto extends RelationPropertyDto {
  @IsUUID()
  rowId: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BASE_LIMITS.relationIdsPerCall)
  @IsUUID(undefined, { each: true })
  add?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(BASE_LIMITS.relationIdsPerCall)
  @IsUUID(undefined, { each: true })
  remove?: string[];

  @IsOptional()
  @IsString()
  requestId?: string;
}
