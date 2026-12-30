import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { RequireSessionAuth } from '../../common/decorators/require-session-auth.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { UserRole } from '../../common/helpers/types/permission';
import { ActivateLicenseDto } from './dto/license.dto';
import { LicenseService, LocalLicenseInfo } from './license.service';

/**
 * The license the client's settings page reads.
 *
 * This build always runs the enterprise edition, so the endpoints answer with a
 * permanent enterprise license instead of the 404 an install without the
 * enterprise modules used to return.
 */
@UseGuards(JwtAuthGuard)
@RequireSessionAuth()
@Controller('license')
export class LicenseController {
  constructor(private readonly licenseService: LicenseService) {}

  @HttpCode(HttpStatus.OK)
  @Post('info')
  async info(
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ): Promise<LocalLicenseInfo> {
    this.ensureAdmin(user);

    return this.licenseService.getLicenseInfo(workspace);
  }

  @HttpCode(HttpStatus.OK)
  @Post('activate')
  async activate(
    @Body() dto: ActivateLicenseDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ): Promise<LocalLicenseInfo> {
    this.ensureAdmin(user);

    return this.licenseService.activateLicense(dto.licenseKey, workspace);
  }

  @HttpCode(HttpStatus.NO_CONTENT)
  @Post('remove')
  async remove(
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ): Promise<void> {
    this.ensureAdmin(user);

    await this.licenseService.removeLicense();
  }

  /** The license page is for workspace admins, matching the client gate. */
  private ensureAdmin(user: User): void {
    const isAdmin =
      user.role === UserRole.OWNER || user.role === UserRole.ADMIN;
    if (!isAdmin) {
      throw new ForbiddenException();
    }
  }
}
