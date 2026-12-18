import { Module, forwardRef } from '@nestjs/common';
import { AiController } from './ai.controller';
import { AiGatewayClient } from './ai-gateway.client';
import { AiGovernanceService } from './ai-governance.service';
import { AiReviewService } from './ai-review.service';
import { AiGenerationService } from './ai-generation.service';
import { AiAuthorAssistService } from './ai-author-assist.service';
import { AiIntakeService } from './ai-intake.service';
import { AiCalibrationService } from './ai-calibration.service';
import { VariantCalibrationService } from './variant-calibration.service';
import { CryptoModule } from '../crypto/crypto.module';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { PoliciesModule } from '../policies/policies.module';
import { OriginalityModule } from '../originality/originality.module';
import { ServerSigningProvider } from '../crypto/server-signing-provider';

@Module({
  imports: [
    CryptoModule,
    AuditModule,
    AuthModule,
    PoliciesModule,
    forwardRef(() => OriginalityModule),
  ],
  controllers: [AiController],
  providers: [
    AiGatewayClient,
    AiGovernanceService,
    AiReviewService,
    AiGenerationService,
    AiAuthorAssistService,
    AiIntakeService,
    AiCalibrationService,
    VariantCalibrationService,
    ServerSigningProvider,
  ],
  exports: [
    AiGatewayClient,
    AiGovernanceService,
    AiReviewService,
    AiGenerationService,
    AiAuthorAssistService,
    AiIntakeService,
    AiCalibrationService,
    VariantCalibrationService,
  ],
})
export class AiModule {}
