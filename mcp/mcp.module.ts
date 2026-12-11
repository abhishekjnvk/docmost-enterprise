import { Module } from '@nestjs/common';
import { CommentModule } from '../../core/comment/comment.module';
import { PageModule } from '../../core/page/page.module';
import { SearchModule } from '../../core/search/search.module';
import { SpaceModule } from '../../core/space/space.module';
import { McpController } from './mcp.controller';
import { McpService } from './mcp.service';

@Module({
  imports: [PageModule, SearchModule, SpaceModule, CommentModule],
  controllers: [McpController],
  providers: [McpService],
  exports: [McpService],
})
export class McpModule {}
