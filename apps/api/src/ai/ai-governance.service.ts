import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { KEY_PROVIDER, KeyProvider } from '../crypto/key-provider.interface';
import { AiGatewayClient, GatewayProviderConfig } from './ai-gateway.client';
import { ToggleKillSwitchInput } from '@examvault/shared';

const UNPINNED_ALIASES = new Set(['latest', 'auto', 'default', 'current', '*', 'main', 'edge']);

@Injectable()
export class AiGovernanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly gateway: AiGatewayClient,
    @Inject(KEY_PROVIDER) private readonly keyProvider: KeyProvider,
  ) {}

  /**
   * Ensure non-human system identities exist:
   * - ai-service (AI_SERVICE): authors AI-generated drafts, no login
   * - ai-approver (AI_APPROVER): holds dedicated Ed25519 signing key for AI_AUTONOMOUS_APPROVAL / POLICY_AUTO_APPROVAL
   */
  async ensureSystemIdentities() {
    let aiService = await this.prisma.user.findUnique({
      where: { email: 'ai-service@system.examvault.local' },
    });
    if (!aiService) {
      aiService = await this.prisma.user.create({
        data: {
          email: 'ai-service@system.examvault.local',
          name: 'AI Service Identity',
          passwordHash: '!SYSTEM_IDENTITY_NO_LOGIN!',
          role: 'AI_SERVICE' as any,
          mustSetupMfa: false,
          isActive: true,
        },
      });
    }

    let aiApprover = await this.prisma.user.findUnique({
      where: { email: 'ai-approver@system.examvault.local' },
      include: { signingKey: true },
    });
    if (!aiApprover) {
      aiApprover = await this.prisma.user.create({
        data: {
          email: 'ai-approver@system.examvault.local',
          name: 'AI Approver System Key',
          passwordHash: '!SYSTEM_IDENTITY_NO_LOGIN!',
          role: 'AI_APPROVER' as any,
          mustSetupMfa: false,
          isActive: true,
        },
        include: { signingKey: true },
      });
    }

    if (!aiApprover.signingKey) {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      const pubDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      const privDer = privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer;
      const wrapped = await this.keyProvider.wrapKey(privDer);
      const keyId = this.keyProvider.getKeyId();

      await this.prisma.userSigningKey.create({
        data: {
          userId: aiApprover.id,
          publicKey: pubDer.toString('base64'),
          wrappedPrivateKey: wrapped,
          keyId,
        },
      });
      aiApprover = await this.prisma.user.findUniqueOrThrow({
        where: { id: aiApprover.id },
        include: { signingKey: true },
      });
    }

    return { aiService, aiApprover };
  }

  async assertAdminStepUpMfa(adminId: string, totpToken: string) {
    const admin = await this.prisma.user.findUniqueOrThrow({ where: { id: adminId } });
    if (admin.role !== 'ADMIN') {
      throw new ForbiddenException('Only ADMIN users may perform this operation');
    }
    const valid = await this.auth.verifyStepUpTotp(adminId, totpToken);
    if (!valid) {
      await this.audit.log({
        actorId: adminId,
        action: 'STEP_UP_MFA_FAILURE',
        targetType: 'ai_governance',
        metadata: { reason: 'invalid_totp' },
      });
      throw new ForbiddenException('Step-up MFA verification failed');
    }
    await this.audit.log({
      actorId: adminId,
      action: 'STEP_UP_MFA_SUCCESS',
      targetType: 'ai_governance',
    });
  }

  // ── Kill Switch (H7) ──────────────────────────────────────────────

  async isKillSwitchActive(examId?: string): Promise<boolean> {
    const globalSwitch = await this.prisma.aiKillSwitch.findFirst({
      where: { examId: null, isActive: true },
    });
    if (globalSwitch) return true;

    if (examId) {
      const examSwitch = await this.prisma.aiKillSwitch.findUnique({
        where: { examId },
      });
      if (examSwitch?.isActive) return true;
    }
    return false;
  }

  async getKillSwitchStatus() {
    return this.prisma.aiKillSwitch.findMany({
      orderBy: { toggledAt: 'desc' },
    });
  }

  async toggleKillSwitch(input: ToggleKillSwitchInput, adminId: string) {
    await this.assertAdminStepUpMfa(adminId, input.totpToken);

    const existing = await this.prisma.aiKillSwitch.findFirst({
      where: { examId: input.examId ?? null },
    });

    const record = existing
      ? await this.prisma.aiKillSwitch.update({
          where: { id: existing.id },
          data: {
            isActive: input.isActive,
            reason: input.reason,
            toggledById: adminId,
            toggledAt: new Date(),
          },
        })
      : await this.prisma.aiKillSwitch.create({
          data: {
            examId: input.examId ?? null,
            isActive: input.isActive,
            reason: input.reason,
            toggledById: adminId,
          },
        });

    if (!input.examId) {
      // Sync global kill switch to ai-gateway (best-effort; DB is authoritative)
      await this.gateway.setKillSwitch(input.isActive).catch(() => {});
    }

    await this.audit.log({
      actorId: adminId,
      action: 'AI_KILL_SWITCH_TOGGLED',
      targetType: 'ai_kill_switch',
      targetId: record.id,
      metadata: {
        examId: input.examId ?? 'GLOBAL',
        isActive: input.isActive,
        reason: input.reason,
      },
    });

    return record;
  }

  // ── Providers & Pinning ───────────────────────────────────────────

  private assertPinnedModel(modelId: string, modelVersion: string) {
    const ver = modelVersion.trim().toLowerCase();
    const id = modelId.trim().toLowerCase();
    if (!id || !ver || UNPINNED_ALIASES.has(ver) || id.endsWith(':latest')) {
      throw new BadRequestException(
        `Model must be explicitly pinned with modelId and modelVersion (refused: ${modelId}@${modelVersion})`,
      );
    }
  }

  async toRuntimeConfig(_providerId?: string, overrideModelId?: string | null): Promise<GatewayProviderConfig> {
    const localEnv = this.getLocalEnvConfig();
    if (localEnv && process.env.AI_PROVIDER_MODE !== 'MOCK') {
      return {
        providerType: 'LOCAL',
        baseUrl: localEnv.baseUrl,
        modelId: overrideModelId || localEnv.modelId,
        modelVersion: localEnv.modelVersion,
        timeoutMs: Number(process.env.AI_LOCAL_TIMEOUT_MS || '120000'),
      };
    }

    const mockModelId = overrideModelId || process.env.AI_MOCK_MODEL_ID || 'mock-deterministic-v1';
    const mockModelVersion = process.env.AI_MOCK_MODEL_VERSION || '2026-12-01';
    this.assertPinnedModel(mockModelId, mockModelVersion);
    return {
      providerType: 'MOCK',
      modelId: mockModelId,
      modelVersion: mockModelVersion,
    };
  }

  private getLocalEnvConfig() {
    const enabled = (process.env.AI_LOCAL_ENABLED || 'true').toLowerCase() !== 'false';
    const baseUrl = process.env.AI_LOCAL_BASE_URL?.trim();
    const modelId = process.env.AI_LOCAL_MODEL_ID?.trim();
    const modelVersion = (process.env.AI_LOCAL_MODEL_VERSION || '2026-12-01').trim();
    if (!enabled || !baseUrl || !modelId) return null;
    this.assertPinnedModel(modelId, modelVersion);
    return { baseUrl, modelId, modelVersion };
  }

  async resolveDefaultProviderId(_adminId?: string): Promise<string> {
    return this.getLocalEnvConfig() && process.env.AI_PROVIDER_MODE !== 'MOCK' ? 'local-env' : 'mock-default';
  }

  // ── Exposure Reports (P4) ─────────────────────────────────────────

  async recordExposure(params: {
    questionVersionId: string;
    providerId?: string;
    providerType: string;
    modelId: string;
    operation: string;
  }) {
    const rec = await this.prisma.aiExposureRecord.create({
      data: {
        questionVersionId: params.questionVersionId,
        providerId: params.providerId ?? null,
        providerType: params.providerType,
        modelId: params.modelId,
        operation: params.operation,
      },
    });

    if (params.providerType === 'HOSTED') {
      await this.audit.log({
        action: 'AI_EXPOSURE_RECORDED',
        targetType: 'question_version',
        targetId: params.questionVersionId,
        metadata: {
          providerType: params.providerType,
          modelId: params.modelId,
          operation: params.operation,
        },
      });
    }
    return rec;
  }

  async getExposureSummary() {
    const grouped = await this.prisma.aiExposureRecord.groupBy({
      by: ['providerType', 'modelId', 'operation'],
      _count: { id: true },
    });
    return grouped.map((g) => ({
      providerType: g.providerType,
      modelId: g.modelId,
      operation: g.operation,
      count: g._count.id,
    }));
  }
}
