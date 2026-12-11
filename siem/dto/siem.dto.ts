import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export const SIEM_TYPES = ['http', 'splunk_hec', 'datadog'] as const;
export type SiemDestinationType = (typeof SIEM_TYPES)[number];

export class CreateSiemDestinationDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name: string;

  @IsIn(SIEM_TYPES)
  type: SiemDestinationType;

  @IsObject()
  config: Record<string, any>;

  @IsOptional()
  @IsObject()
  secrets?: Record<string, string>;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateSiemDestinationDto {
  @IsUUID()
  destinationId: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsObject()
  config?: Record<string, any>;

  @IsOptional()
  @IsObject()
  secrets?: Record<string, string>;

  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class SiemDestinationIdDto {
  @IsUUID()
  destinationId: string;
}

export class TestSiemDestinationDto {
  @IsIn(SIEM_TYPES)
  type: SiemDestinationType;

  @IsObject()
  config: Record<string, any>;

  @IsOptional()
  @IsObject()
  secrets?: Record<string, string>;

  @IsOptional()
  @IsUUID()
  destinationId?: string;
}
