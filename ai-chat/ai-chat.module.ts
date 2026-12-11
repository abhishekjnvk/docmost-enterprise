import { Module } from '@nestjs/common';
import { PageModule } from '../../core/page/page.module';
import { SearchModule } from '../../core/search/search.module';
import { StorageModule } from '../../integrations/storage/storage.module';
import { AiModule } from '../ai/ai.module';
import { AiChatController } from './ai-chat.controller';
import { AiChatService } from './ai-chat.service';

@Module({
  imports: [AiModule, PageModule, SearchModule, StorageModule],
  controllers: [AiChatController],
  providers: [AiChatService],
  exports: [AiChatService],
})
export class AiChatModule {}
