import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Roles } from '../auth/auth.guard';
import { AiGatewayClient } from './ai-gateway.client';
import { AiGovernanceService } from './ai-governance.service';
import { AiReviewService } from './ai-review.service';
import { AiGenerationService } from './ai-generation.service';
import { AiAuthorAssistService } from './ai-author-assist.service';
import { AiCalibrationService } from './ai-calibration.service';
import { VariantCalibrationService } from './variant-calibration.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  AiAuthorAssistSchema,
  CreateAiGenerationBatchSchema,
  ToggleKillSwitchSchema,
} from '@examvault/shared';

@ApiTags('AI')
@Controller('ai')
export class AiController {
  constructor(
    private readonly gateway: AiGatewayClient,
    private readonly governance: AiGovernanceService,
    private readonly aiReview: AiReviewService,
    private readonly generation: AiGenerationService,
    private readonly authorAssist: AiAuthorAssistService,
    private readonly calibration: AiCalibrationService,
    private readonly variantCalibration: VariantCalibrationService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('health')
  @Roles('ADMIN', 'AUDITOR')
  @ApiOperation({ summary: 'Get AI gateway and kill-switch status (counts/statuses only)' })
  async health() {
    const [gw, killSwitches] = await Promise.all([
      this.gateway.health(),
      this.governance.getKillSwitchStatus(),
    ]);
    const localOllama = {
      enabled: (process.env.AI_LOCAL_ENABLED || 'true').toLowerCase() !== 'false',
      baseUrl: process.env.AI_LOCAL_BASE_URL || 'http://localhost:11434',
      modelId: process.env.AI_LOCAL_MODEL_ID || 'qwen2.5:3b',
      modelVersion: process.env.AI_LOCAL_MODEL_VERSION || '2026-12-01',
    };
    return { success: true, data: { gateway: gw, killSwitches, localOllama } };
  }

  @Post('kill-switch')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Toggle global or exam AI kill switch (ADMIN + step-up MFA)' })
  async toggleKillSwitch(@Body() body: any, @Req() req: Request) {
    const parsed = ToggleKillSwitchSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const data = await this.governance.toggleKillSwitch(parsed.data, req.userId!);
    return { success: true, data };
  }

  @Get('batches')
  @Roles('ADMIN', 'AUDITOR')
  @ApiOperation({ summary: 'List AI generation batches (counts and statuses ONLY — H5)' })
  async listBatches() {
    const data = await this.generation.listBatches();
    return { success: true, data };
  }

  @Post('batches')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Launch AI question generation batch (returns counts/statuses ONLY — H5)' })
  async createBatch(@Body() body: any, @Req() req: Request) {
    const parsed = CreateAiGenerationBatchSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const data = await this.generation.createAndRunBatch(parsed.data, req.userId!);
    return { success: true, data };
  }

  @Get('exposure')
  @Roles('ADMIN', 'AUDITOR')
  @ApiOperation({ summary: 'Get AI provider content exposure summary counts (P4)' })
  async exposureSummary() {
    const data = await this.governance.getExposureSummary();
    return { success: true, data };
  }

  @Get('submitted-questions')
  @Roles('ADMIN')
  @ApiOperation({
    summary: 'List submitted human-authored question metadata ONLY (no stem/options/answer — H5)',
  })
  async listSubmittedQuestions(
    @Query('subjectId') subjectId?: string,
    @Query('topicId') topicId?: string,
    @Query('onlyWithoutAiReport') onlyWithoutAiReport?: string,
    @Query('limit') limit?: string,
  ) {
    const data = await this.aiReview.listSubmittedQuestionMetadata({
      subjectId: subjectId || undefined,
      topicId: topicId || undefined,
      onlyWithoutAiReport: onlyWithoutAiReport === 'true',
      limit: limit ? Number(limit) : undefined,
    });
    return { success: true, data };
  }

  @Post('review/:versionId')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Run local Ollama AI review on a submitted question version (status/flags only)' })
  async reviewQuestionVersion(@Param('versionId') versionId: string, @Req() req: Request) {
    const providerId = await this.governance.resolveDefaultProviderId(req.userId!);
    const saved = await this.aiReview.runAiReview(versionId, { overrideProviderId: providerId });
    return {
      success: true,
      data: {
        questionVersionId: saved.questionVersionId,
        modelId: saved.modelId,
        modelVersion: saved.modelVersion,
        hasHighFlag: saved.hasHighFlag,
        hasMediumFlag: saved.hasMediumFlag,
        keyMismatch: saved.keyMismatch,
        unstableAnswers: saved.unstableAnswers,
        spreadExceeded: saved.spreadExceeded,
        status: saved.status,
      },
    };
  }

  @Post('review-submitted')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Run local Ollama AI review on pending already-submitted questions (counts/statuses only)' })
  async reviewPendingSubmitted(@Body() body: { limit?: number }, @Req() req: Request) {
    const data = await this.aiReview.reviewPendingSubmittedQuestions(body?.limit ?? 5, req.userId!);
    return { success: true, data };
  }

  @Post('author-assist')
  @Roles('EXAMINER', 'ADMIN')
  @ApiOperation({ summary: 'AI Question Authoring Assist: convert plain text / symbol names to LaTeX' })
  async assistAuthoring(@Body() body: any) {
    const parsed = AiAuthorAssistSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues);
    const data = await this.authorAssist.assist(parsed.data);
    return { success: true, data };
  }

  @Post('check-draft')
  @Roles('EXAMINER')
  @ApiOperation({ summary: 'AI verification check on an unsaved examiner question draft' })
  async checkDraft(@Body() body: any) {
    const data = await this.authorAssist.checkDraft(body || {});
    return { success: true, data };
  }

  @Post('check-question/:questionId')
  @Roles('EXAMINER')
  @ApiOperation({ summary: 'AI verification check on an examiner’s own question' })
  async checkQuestion(@Param('questionId') questionId: string, @Req() req: Request) {
    const data = await this.authorAssist.checkQuestion(questionId, req.userId!);
    return { success: true, data };
  }

  @Get('calibration')
  @Roles('ADMIN', 'AUDITOR')
  @ApiOperation({ summary: 'List AI calibration reports and gate status' })
  async listCalibrations(@Query('examId') examId?: string) {
    const data = await this.calibration.listReports(examId);
    return { success: true, data };
  }

  @Post('calibration/import')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Import AI calibration report (first ADMIN)' })
  async importCalibration(@Body() body: any, @Req() req: Request) {
    if (!body?.examId) throw new BadRequestException('examId is required');
    const data = await this.calibration.importReport(body.examId, body, req.userId!);
    return { success: true, data };
  }

  @Post('calibration/:id/approve')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Approve or reject AI calibration report (second ADMIN)' })
  async approveCalibration(
    @Param('id') id: string,
    @Body() body: { decision: 'APPROVE' | 'REJECT' },
    @Req() req: Request,
  ) {
    const data = await this.calibration.approveReport(id, body.decision, req.userId!);
    return { success: true, data };
  }

  @Post('variant-calibration/import')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Import variant calibration report (first ADMIN)' })
  async importVariantCalibration(@Body() body: any, @Req() req: Request) {
    if (!body?.examId) throw new BadRequestException('examId is required');
    const data = await this.variantCalibration.importReport(body.examId, body, req.userId!);
    return { success: true, data };
  }

  @Post('variant-calibration/:id/approve')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Approve or reject variant calibration report (second ADMIN)' })
  async approveVariantCalibration(
    @Param('id') id: string,
    @Body() body: { decision: 'APPROVE' | 'REJECT' },
    @Req() req: Request,
  ) {
    const data = await this.variantCalibration.approveReport(id, body.decision, req.userId!);
    return { success: true, data };
  }
}
