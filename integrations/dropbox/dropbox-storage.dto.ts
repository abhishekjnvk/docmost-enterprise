import {
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class DropboxResolveDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  url: string;
}

export class DropboxItemDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  itemId: string;

  @IsOptional()
  @IsString()
  @MaxLength(16)
  kind?: string;
}

export class DropboxChildrenDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  folderId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;
}

export class DropboxSearchDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  query: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  cursor?: string;
}
