import { Module } from '@nestjs/common';
import { PoliciesService } from './policies.service';
import { PoliciesController } from './policies.controller';
import { SetVariantPolicyService } from './set-variant-policy.service';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [PrismaModule, AuditModule],
  controllers: [PoliciesController],
  providers: [PoliciesService, SetVariantPolicyService],
  exports: [PoliciesService, SetVariantPolicyService],
})
export class PoliciesModule {}
