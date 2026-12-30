import { IsString, MaxLength, MinLength } from 'class-validator';

export class ActivateLicenseDto {
  /** The signed key the customer pasted; this build does not depend on it. */
  @IsString()
  @MinLength(1)
  @MaxLength(10_000)
  licenseKey: string;
}
