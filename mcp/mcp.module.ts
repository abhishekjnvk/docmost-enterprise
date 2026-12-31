import { Module } from '@nestjs/common';
import { AttachmentModule } from '../../core/attachment/attachment.module';
import { CommentModule } from '../../core/comment/comment.module';
import { LabelModule } from '../../core/label/label.module';
import { PageModule } from '../../core/page/page.module';
import { SearchModule } from '../../core/search/search.module';
import { SpaceModule } from '../../core/space/space.module';
import { BaseModule } from '../base/base.module';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';

@Module({
  imports: [
    PageModule,
    SearchModule,
    SpaceModule,
    CommentModule,
    BaseModule,
    LabelModule,
    AttachmentModule,
  ],
  controllers: [McpController],
  providers: [McpService],
  exports: [McpService],
})
export class McpModule {}
