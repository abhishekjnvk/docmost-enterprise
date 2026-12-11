import { IsNotEmpty, IsString, IsUUID } from 'class-validator';

export class StartPdfExportDto {
  @IsUUID()
  pageId: string;
}

export class PdfRenderPayloadDto {
  @IsUUID()
  pageId: string;

  @IsString()
  @IsNotEmpty()
  token: string;
}
