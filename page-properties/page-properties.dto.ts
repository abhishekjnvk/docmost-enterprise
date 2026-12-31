import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { PAGE_PROPERTY_LIMITS } from './page-properties.types';

export class PagePropertiesQueryDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  /** Partial read: the pollers re-read only the fields that change on their own. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PAGE_PROPERTY_LIMITS.choices)
  @IsString({ each: true })
  propertyIds?: string[];
}

export class CreatePagePropertyDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  // absent for system properties, whose name the server owns
  @IsOptional()
  @IsString()
  @MaxLength(PAGE_PROPERTY_LIMITS.name)
  name?: string;

  @IsString()
  @IsNotEmpty()
  type: string;

  @IsOptional()
  @IsObject()
  typeOptions?: Record<string, unknown>;
}

export class UpdatePagePropertyDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsString()
  @IsNotEmpty()
  propertyId: string;

  /** The version the editor was showing; a mismatch means someone else wrote. */
  @IsInt()
  @Min(0)
  expectedSchemaVersion: number;

  // null is a real value (an empty column), so presence matters, not truthiness
  @IsOptional()
  expectedValue?: unknown;

  @IsOptional()
  @IsString()
  @MaxLength(PAGE_PROPERTY_LIMITS.name)
  name?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  type?: string;

  /** Patch semantics: a null value removes that option. */
  @IsOptional()
  @IsObject()
  typeOptions?: Record<string, unknown>;

  /** Only needed when a date conversion has to reinterpret stored values. */
  @IsOptional()
  @IsString()
  timeZone?: string;
}

export class DeletePagePropertyDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsString()
  @IsNotEmpty()
  propertyId: string;

  @IsInt()
  @Min(0)
  expectedSchemaVersion: number;

  @IsOptional()
  expectedValue?: unknown;
}

export class ReorderPagePropertyDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsString()
  @IsNotEmpty()
  propertyId: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(PAGE_PROPERTY_LIMITS.position)
  position: string;

  @IsInt()
  @Min(0)
  expectedSchemaVersion: number;
}

export class UpdatePagePropertyValuesDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsObject()
  expectedSchemaVersions: Record<string, number>;

  @IsOptional()
  @IsObject()
  values?: Record<string, unknown>;

  @IsOptional()
  @IsObject()
  expectedValues?: Record<string, unknown>;

  /** Delta form, used by multi select and multi person columns. */
  @IsOptional()
  @IsObject()
  selectionChanges?: Record<string, Record<string, boolean>>;
}

export function hasOwn(source: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(source, key);
}
