import {
  ArrayMaxSize,
  IsArray,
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
