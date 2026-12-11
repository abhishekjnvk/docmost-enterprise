import {
  IsArray,
  IsEnum,
  IsOptional,
  IsUUID,
} from 'class-validator';
import { PaginationOptions } from '@docmost/db/pagination/pagination-options';
import { PagePermissionRole } from '../../../common/helpers/types/permission';

export class PageIdPermissionDto {
  @IsUUID()
  pageId: string;
}

export class AddPagePermissionDto {
  @IsUUID()
  pageId: string;

  @IsEnum(PagePermissionRole)
  role: PagePermissionRole;

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  userIds?: string[];

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  groupIds?: string[];
}

export class RemovePagePermissionDto {
  @IsUUID()
  pageId: string;

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  userIds?: string[];

  @IsOptional()
  @IsArray()
  @IsUUID('all', { each: true })
  groupIds?: string[];
}

export class UpdatePagePermissionRoleDto {
  @IsUUID()
  pageId: string;

  @IsEnum(PagePermissionRole)
  role: PagePermissionRole;

  @IsOptional()
  @IsUUID()
  userId?: string;

  @IsOptional()
  @IsUUID()
  groupId?: string;
}

export class GetPagePermissionsDto extends PaginationOptions {
  @IsUUID()
  pageId: string;
}
