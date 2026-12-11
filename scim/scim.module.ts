import { Module } from '@nestjs/common';
import { WorkspaceModule } from '../../core/workspace/workspace.module';
import { ScimController } from './scim.controller';
import { ScimTokenController } from './scim-token.controller';
import { ScimService } from './scim.service';

@Module({
  imports: [WorkspaceModule],
  controllers: [ScimTokenController, ScimController],
  providers: [ScimService],
  exports: [ScimService],
})
export class ScimModule {}
