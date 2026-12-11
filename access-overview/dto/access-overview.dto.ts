import { IsUUID } from 'class-validator';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';

export class UserAccessSummaryDto {
  @IsUUID()
  userId: string;
}

export class UserAccessPaginatedDto extends PaginationOptions {
  @IsUUID()
  userId: string;
}

export class GroupAccessSummaryDto {
  @IsUUID()
  groupId: string;
}

export class GroupAccessPaginatedDto extends PaginationOptions {
  @IsUUID()
  groupId: string;
}
