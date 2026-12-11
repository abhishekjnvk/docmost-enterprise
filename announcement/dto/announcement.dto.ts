import {
  IsBoolean,
  IsDateString,
  IsIn,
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

export type AnnouncementTypeDto =
  | 'info'
  | 'success'
  | 'warning'
  | 'critical'
  | 'neutral';

export type AnnouncementColorDto =
  | 'blue'
  | 'green'
  | 'yellow'
  | 'red'
  | 'purple'
  | 'gray'
  | 'black';

export type AnnouncementAudienceDto = 'members' | 'everyone';

export class ListAnnouncementsDto {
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

  @IsOptional()
  @IsIn(['active', 'archived', 'all'])
  status?: 'active' | 'archived' | 'all';
}

export class AnnouncementIdDto {
  @IsUUID()
  announcementId: string;
}

export class CreateAnnouncementDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  title: string;

  @IsIn(['info', 'success', 'warning', 'critical', 'neutral'])
  type: AnnouncementTypeDto;

  @IsIn(['blue', 'green', 'yellow', 'red', 'purple', 'gray', 'black'])
  color: AnnouncementColorDto;

  @IsObject()
  content: Record<string, any>;

  @IsBoolean()
  isDismissible: boolean;

  @IsIn(['members', 'everyone'])
  audience: AnnouncementAudienceDto;

  @IsOptional()
  @IsDateString()
  startsAt?: string | null;

  @IsOptional()
  @IsDateString()
  endsAt?: string | null;

  @IsOptional()
  @IsBoolean()
  replace?: boolean;
}

export class UpdateAnnouncementDto extends CreateAnnouncementDto {
  @IsUUID()
  announcementId: string;
}
