import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  MEMBER_SORT_KEYS,
  MEMBER_STATUSES,
  MemberSortKey,
  MemberStatus,
} from '../analytics.types';

export const ANALYTICS_DAYS = [7, 28, 90, 365, 'all'] as const;

export class AnalyticsPeriodDto {
  @IsIn(ANALYTICS_DAYS as unknown as (number | string)[])
  days: 7 | 28 | 90 | 365 | 'all';

  @IsString()
  @MaxLength(64)
  timezone: string;

  /** Pins the end of the window so paged results share one range. */
  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class PageAnalyticsDto extends AnalyticsPeriodDto {
  @IsUUID()
  pageId: string;
}

export class PageAnalyticsSummaryDto {
  @IsUUID()
  pageId: string;
}

export class PageViewersDto extends AnalyticsPeriodDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;
}

export class SpaceAnalyticsDto extends AnalyticsPeriodDto {
  @IsUUID()
  spaceId: string;
}

export class AnalyticsMembersDto extends AnalyticsPeriodDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  page?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  @Type(() => Number)
  limit?: number;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  query?: string;

  @IsOptional()
  @IsIn(MEMBER_SORT_KEYS as unknown as string[])
  sort?: MemberSortKey;

  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';

  @IsOptional()
  @IsIn(MEMBER_STATUSES as unknown as string[])
  status?: MemberStatus;
}

export class SpaceMembersDto extends AnalyticsMembersDto {
  @IsUUID()
  spaceId: string;
}

export class SearchTrackingDto {
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  query: string;

  @IsInt()
  @Min(0)
  @Type(() => Number)
  resultCount: number;

  @IsOptional()
  @IsUUID()
  clickedPageId?: string;

  @IsOptional()
  @IsUUID()
  spaceId?: string;
}
