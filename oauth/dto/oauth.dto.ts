import {
  IsArray,
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
} from 'class-validator';

export class AuthorizeInfoDto {
  @IsString()
  @IsNotEmpty()
  response_type: string;

  @IsUUID()
  client_id: string;

  @IsString()
  @IsNotEmpty()
  redirect_uri: string;

  @IsOptional()
  @IsString()
  state?: string;

  @IsOptional()
  @IsString()
  code_challenge?: string;

  @IsOptional()
  @IsString()
  code_challenge_method?: string;

  @IsOptional()
  @IsString()
  scope?: string;

  @IsOptional()
  @IsString()
  resource?: string;
}

export class ApproveAuthorizationDto extends AuthorizeInfoDto {
  @IsBoolean()
  approved: boolean;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  approvedScopes?: string[];
}

export class RevokeGrantDto {
  @IsUUID()
  grantId: string;
}

export class RegisterClientDto {
  @IsOptional()
  @IsString()
  client_name?: string;

  @IsArray()
  @IsString({ each: true })
  redirect_uris: string[];

  @IsOptional()
  @IsString()
  client_uri?: string;

  @IsOptional()
  @IsString()
  logo_uri?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  grant_types?: string[];

  @IsOptional()
  @IsString()
  scope?: string;

  @IsOptional()
  @IsString()
  token_endpoint_auth_method?: string;
}

export class TokenRequestDto {
  @IsString()
  @IsNotEmpty()
  grant_type: string;

  @IsOptional()
  @IsString()
  code?: string;

  @IsOptional()
  @IsString()
  redirect_uri?: string;

  @IsOptional()
  @IsString()
  client_id?: string;

  @IsOptional()
  @IsString()
  client_secret?: string;

  @IsOptional()
  @IsString()
  code_verifier?: string;

  @IsOptional()
  @IsString()
  refresh_token?: string;

  @IsOptional()
  @IsString()
  resource?: string;
}

export class RevokeTokenDto {
  @IsString()
  @IsNotEmpty()
  token: string;

  @IsOptional()
  @IsString()
  token_type_hint?: string;
}
