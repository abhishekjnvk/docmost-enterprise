import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { User, Workspace } from '@docmost/db/types/entity.types';
import { ApiKeyScope } from '../../common/decorators/api-key-scope.decorator';
import { AuthUser } from '../../common/decorators/auth-user.decorator';
import { AuthWorkspace } from '../../common/decorators/auth-workspace.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  CreateVerificationDto,
  RejectApprovalDto,
  UpdateVerificationDto,
  VerificationListDto,
  VerificationPageIdDto,
  VerifyPageDto,
} from './dto/page-verification.dto';
import { PageVerificationService } from './page-verification.service';

@UseGuards(JwtAuthGuard)
@Controller('pages')
export class PageVerificationController {
  constructor(
    private readonly pageVerificationService: PageVerificationService,
  ) {}

  @ApiKeyScope('read')
  @HttpCode(HttpStatus.OK)
  @Post('verification-info')
  async getVerificationInfo(
    @Body() dto: VerificationPageIdDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.getVerificationInfo(dto, user);
  }

  @ApiKeyScope('read')
  @HttpCode(HttpStatus.OK)
  @Post('verification-changes')
  async getVerificationChanges(
    @Body() dto: VerificationPageIdDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.getVerificationChanges(dto, user);
  }

  /**
   * The review dialog asks for this path instead of `verification-changes` once
   * page properties are licensed. Both hand back the same comparison, property
   * diffs included; they stay separate paths because the client picks one.
   */
  @ApiKeyScope('read')
  @HttpCode(HttpStatus.OK)
  @Post('properties/verification-changes')
  async getPropertyVerificationChanges(
    @Body() dto: VerificationPageIdDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.getVerificationChanges(dto, user);
  }

  @ApiKeyScope('read')
  @HttpCode(HttpStatus.OK)
  @Post('verification-revision')
  async getReviewRevision(
    @Body() dto: VerificationPageIdDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.getReviewRevision(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('create-verification')
  async createVerification(
    @Body() dto: CreateVerificationDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.createVerification(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('update-verification')
  async updateVerification(
    @Body() dto: UpdateVerificationDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.updateVerification(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('delete-verification')
  async deleteVerification(
    @Body() dto: VerificationPageIdDto,
    @AuthUser() user: User,
  ) {
    await this.pageVerificationService.deleteVerification(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('verify')
  async verifyPage(@Body() dto: VerifyPageDto, @AuthUser() user: User) {
    return this.pageVerificationService.verifyPage(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('submit-for-approval')
  async submitForApproval(
    @Body() dto: VerificationPageIdDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.submitForApproval(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('reject-approval')
  async rejectApproval(
    @Body() dto: RejectApprovalDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.rejectApproval(dto, user);
  }

  @HttpCode(HttpStatus.OK)
  @Post('mark-obsolete')
  async markObsolete(
    @Body() dto: VerificationPageIdDto,
    @AuthUser() user: User,
  ) {
    return this.pageVerificationService.markObsolete(dto, user);
  }

  @ApiKeyScope('read')
  @HttpCode(HttpStatus.OK)
  @Post('verifications')
  async listVerifications(
    @Body() dto: VerificationListDto,
    @AuthUser() user: User,
    @AuthWorkspace() workspace: Workspace,
  ) {
    return this.pageVerificationService.listVerifications(dto, user, workspace);
  }
}
