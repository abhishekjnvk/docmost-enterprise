import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

export class MfaSetupDto {
  @IsIn(['totp'])
  method: 'totp';
}

export class MfaEnableDto {
  @IsString()
  @IsNotEmpty()
  verificationCode: string;
}

export class MfaPasswordConfirmDto {
  @IsOptional()
  @IsString()
  confirmPassword?: string;
}

export class MfaVerifyDto {
  @IsString()
  @IsNotEmpty()
  code: string;
}
