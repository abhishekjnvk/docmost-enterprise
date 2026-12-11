import {
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class ListTemplatesDto {
  @IsOptional()
  @IsUUID()
  spaceId?: string;

  @IsOptional()
  @IsUUID()
  currentSpaceId?: string;

  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @IsString()
  beforeCursor?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  query?: string;
}

export class TemplateIdDto {
  @IsUUID()
  templateId: string;
}

export class CreateTemplateDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  icon?: string;

  @IsOptional()
  content?: Record<string, any>;

  @IsOptional()
  @IsUUID()
  spaceId?: string | null;
}

export class UpdateTemplateDto {
  @IsUUID()
  templateId: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  icon?: string | null;

  @IsOptional()
  content?: Record<string, any>;

  @IsOptional()
  @IsUUID()
  spaceId?: string | null;
}

export class ApplyTemplateDto {
  @IsUUID()
  templateId: string;

  @IsOptional()
  @IsString()
  templateUpdatedAt?: string;

  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsOptional()
  @IsObject()
  variableValues?: Record<string, string>;
}

export class UseTemplateDto {
  @IsUUID()
  templateId: string;

  @IsOptional()
  @IsString()
  templateUpdatedAt?: string;

  @IsUUID()
  spaceId: string;

  @IsOptional()
  @IsUUID()
  parentPageId?: string;

  @IsOptional()
  @IsObject()
  variableValues?: Record<string, string>;
}
