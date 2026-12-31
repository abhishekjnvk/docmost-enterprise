import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export type VerificationTypeDto = 'expiring' | 'qms';
export type ExpirationModeDto = 'period' | 'fixed' | 'indefinite';
export type PeriodUnitDto = 'day' | 'week' | 'month' | 'year';

export class VerificationPageIdDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;
}

/**
 * A token for the page state the reviewer was looking at, as handed out by
 * `verification-revision`. Decisions that carry a stale token are refused, so a
 * page cannot be verified or approved on a snapshot nobody reviewed.
 */
export class VerifyPageDto extends VerificationPageIdDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  reviewRevision?: string;
}

export class CreateVerificationDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  reviewRevision?: string;

  @IsOptional()
  @IsIn(['expiring', 'qms'])
  type?: VerificationTypeDto;

  @IsOptional()
  @IsIn(['period', 'fixed', 'indefinite'])
  mode?: ExpirationModeDto;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  periodAmount?: number;

  @IsOptional()
  @IsIn(['day', 'week', 'month', 'year'])
  periodUnit?: PeriodUnitDto;

  @IsOptional()
  @IsDateString()
  fixedExpiresAt?: string;

  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(5)
  @IsUUID(undefined, { each: true })
  verifierIds: string[];
}

export class UpdateVerificationDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsOptional()
  @IsIn(['period', 'fixed', 'indefinite'])
  mode?: ExpirationModeDto;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  periodAmount?: number;

  @IsOptional()
  @IsIn(['day', 'week', 'month', 'year'])
  periodUnit?: PeriodUnitDto;

  @IsOptional()
  @IsDateString()
  fixedExpiresAt?: string;

  @IsOptional()
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(5)
  @IsUUID(undefined, { each: true })
  verifierIds?: string[];
}

export class RejectApprovalDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  reviewRevision?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  comment?: string;
}

export class VerificationListDto {
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  spaceIds?: string[];

  @IsOptional()
  @IsUUID()
  verifierId?: string;

  @IsOptional()
  @IsIn(['expiring', 'qms'])
  type?: VerificationTypeDto;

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
