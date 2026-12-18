import { Module } from '@nestjs/common';
import { GenerationController } from './generation.controller';
import { GenerationService } from './generation.service';
import { VariantPipelineService } from './variant-pipeline.service';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CryptoModule } from '../crypto/crypto.module';
import { AiModule } from '../ai/ai.module';
import { OriginalityModule } from '../originality/originality.module';

@Module({
  imports: [PrismaModule, AuditModule, AuthModule, CryptoModule, AiModule, OriginalityModule],
  controllers: [GenerationController],
  providers: [GenerationService, VariantPipelineService],
  exports: [GenerationService, VariantPipelineService],
})
export class GenerationModule {}

