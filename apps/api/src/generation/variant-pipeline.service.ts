import { Injectable, Logger, Optional } from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuditService } from '../audit/audit.service';
import { AiGatewayClient } from '../ai/ai-gateway.client';
import { AiGovernanceService } from '../ai/ai-governance.service';
import { OriginalityService } from '../originality/originality.service';
import {
  seededFisherYates,
  checkVariantDeterministic,
  decideVariant,
  checkSetEquivalence,
  VariantPolicySnapshot,
  VariantQuestionInput,
  VariantSolveResult,
  VariantEquivalenceRun,
  OptionItem,
} from '@examvault/shared';

export interface BaseVariantQuestion {
  versionId: string;
  questionId: string;
  setItemId: string;
  sectionCode: string;
  position: number;
  type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
  marks: number;
  negativeMarks: number;
  language: string;
  difficulty: number;
  timeSeconds: number;
  linkGroupId?: string | null;
  authorHandle?: string;
  stem: string;
  options: OptionItem[];
  correctKey: string;
  solution?: string;
}

export interface VariantPipelinePolicy extends VariantPolicySnapshot {
  variantMaxAttempts: number;
  variantFailureAction: 'FAIL_GENERATION' | 'FALLBACK_TO_BASE';
  maxFallbackPercent: number;
}

export interface ProducedSetItem extends BaseVariantQuestion {
  isVariant: boolean;
  isFallback: boolean;
  variantHash: string | null;
  strategy: string | null;
  verificationSummary: {
    attemptsUsed: number;
    medianDifficultyDelta: number;
    medianTimeRatio: number;
  } | null;
}

export interface VariantPipelineResult {
  status: 'COMPLETED' | 'HOLD' | 'FAILED';
  reason?: string;
  sets: Record<string, ProducedSetItem[]>;
  variantsGenerated: number;
  attemptsUsed: number;
  retries: number;
  fallbacksUsed: number;
  verificationModelDistinct: boolean;
  equivalenceMetrics: Record<string, { meanDifficultyDelta: number; timePercentDiff: number }>;
}

@Injectable()
export class VariantPipelineService {
  private readonly logger = new Logger(VariantPipelineService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cryptoService: CryptoService,
    private readonly audit: AuditService,
    @Optional() private readonly aiGateway?: AiGatewayClient,
    @Optional() private readonly aiGovernance?: AiGovernanceService,
    @Optional() private readonly originality?: OriginalityService,
  ) {}

  async runForPaper(params: {
    requestId: string;
    paperId: string;
    examId: string;
    adminId: string;
    setCodes: string[];
    baseAsSetA: boolean;
    seedHex: string;
    baseQuestions: BaseVariantQuestion[];
    policy: VariantPipelinePolicy;
  }): Promise<VariantPipelineResult> {
    const {
      requestId,
      paperId,
      examId,
      adminId,
      setCodes,
      baseAsSetA,
      seedHex,
      baseQuestions,
      policy,
    } = params;

    if (!this.aiGateway || !this.aiGovernance) {
      await this.audit.log({
        actorId: adminId,
        action: 'VARIANT_GENERATION_HELD',
        targetType: 'PAPER',
        targetId: paperId,
        metadata: { reason: 'AI_GATEWAY_NOT_CONFIGURED' },
      });
      return {
        status: 'HOLD',
        reason: 'AI Gateway is not configured',
        sets: {},
        variantsGenerated: 0,
        attemptsUsed: 0,
        retries: 0,
        fallbacksUsed: 0,
        verificationModelDistinct: false,
        equivalenceMetrics: {},
      };
    }

    if (await this.aiGovernance.isKillSwitchActive(examId)) {
      await this.audit.log({
        actorId: adminId,
        action: 'VARIANT_GENERATION_HELD',
        targetType: 'PAPER',
        targetId: paperId,
        metadata: { reason: 'KILL_SWITCH_ACTIVE' },
      });
      return {
        status: 'HOLD',
        reason: 'AI Kill Switch is active',
        sets: {},
        variantsGenerated: 0,
        attemptsUsed: 0,
        retries: 0,
        fallbacksUsed: 0,
        verificationModelDistinct: false,
        equivalenceMetrics: {},
      };
    }

    await this.audit.log({
      actorId: adminId,
      action: 'VARIANT_PHASE_STARTED',
      targetType: 'PAPER',
      targetId: paperId,
      metadata: { setsCount: setCodes.length, totalBaseQuestions: baseQuestions.length },
    });

    const genProvider = await this.aiGovernance.toRuntimeConfig();
    const verifyProvider = await this.aiGovernance.toRuntimeConfig();
    const verificationModelDistinct = genProvider.modelVersion !== verifyProvider.modelVersion;

    const sets: Record<string, ProducedSetItem[]> = {};
    const siblingVariantsByPos = new Map<number, Array<{ stem: string; options: string[] }>>();
    const equivalenceDeltasBySetAndPos = new Map<string, { delta: number; timeVar: number }>();

    let variantsGenerated = 0;
    let totalAttempts = 0;
    let totalRetries = 0;
    let fallbacksUsed = 0;
    const totalVariantsNeeded =
      baseQuestions.length * (baseAsSetA ? Math.max(0, setCodes.length - 1) : setCodes.length);

    const generateOnePosition = async (
      setCode: string,
      bq: BaseVariantQuestion,
      seedOffset = 0,
    ): Promise<
      | { status: 'OK'; item: ProducedSetItem; delta: number; timeVar: number }
      | { status: 'HOLD'; reason: string }
      | { status: 'FAILED'; reason: string }
    > => {
      const aad = `${requestId}|${setCode}|${bq.position}`;

      // Idempotent resume check
      if (seedOffset === 0) {
        const existing = await (this.prisma as any).variantWorkItem.findUnique({
          where: {
            requestId_setCode_position: { requestId, setCode, position: bq.position },
          },
        });
        if (existing && existing.status === 'ACCEPTED' && existing.encryptedPayload) {
          const dec = await this.cryptoService.decrypt(
            {
              ciphertext: existing.encryptedPayload,
              nonce: existing.nonce,
              tag: existing.tag,
              wrappedKey: existing.wrappedKey,
              keyId: existing.keyId,
            },
            aad,
          );
          const payload = JSON.parse(dec);
          const eqArr: any[] = Array.isArray(existing.equivalenceResults)
            ? existing.equivalenceResults
            : [];
          const eqFirst = eqArr[0] || {};
          const delta = Number(eqFirst.difficultyVariant ?? bq.difficulty) - Number(eqFirst.difficultyBase ?? bq.difficulty);
          const timeVar = Number(eqFirst.timeVariant ?? bq.timeSeconds);
          return {
            status: 'OK',
            delta,
            timeVar,
            item: {
              ...bq,
              stem: payload.stem,
              options: payload.options,
              correctKey: payload.correctKey,
              isVariant: !existing.isFallback,
              isFallback: Boolean(existing.isFallback),
              variantHash: existing.variantHash,
              strategy: existing.strategy,
              verificationSummary: {
                attemptsUsed: existing.attemptsUsed || 1,
                medianDifficultyDelta: delta,
                medianTimeRatio: timeVar / Math.max(1, bq.timeSeconds),
              },
            },
          };
        }
      }

      let failedReasonCodes: string[] = [];
      for (let attempt = 1; attempt <= policy.variantMaxAttempts; attempt++) {
        totalAttempts++;
        if (attempt > 1) totalRetries++;

        let genOut: any = null;
        let jsonRetryUsed = false;
        while (true) {
          try {
            genOut = await this.aiGateway!.generateVariant({
              requestId: `${requestId}:${setCode}:${bq.position}:a${attempt}`,
              examScope: examId,
              provider: genProvider,
              seed: attempt + seedOffset,
              allowedStrategies: policy.allowedStrategies,
              failedReasonCodes: failedReasonCodes.length > 0 ? failedReasonCodes : undefined,
              question: {
                type: bq.type,
                stem: bq.stem,
                options: bq.options,
                correctAnswer: bq.correctKey,
                solution: bq.solution,
                language: bq.language,
              },
            });
            break;
          } catch (err: any) {
            const code = err?.code || '';
            if (
              (code === 'INVALID_MODEL_OUTPUT' || code === 'SCHEMA_VALIDATION_FAILED') &&
              !jsonRetryUsed
            ) {
              jsonRetryUsed = true;
              continue;
            }
            await this.audit.log({
              actorId: adminId,
              action: 'VARIANT_GENERATION_HELD',
              targetType: 'PAPER',
              targetId: paperId,
              metadata: { setCode, position: bq.position, errorCode: code || 'AI_UNAVAILABLE' },
            });
            return { status: 'HOLD', reason: err?.message || 'AI unavailable' };
          }
        }

        const gv = genOut.result;
        const variantInput: VariantQuestionInput = {
          type: bq.type,
          language: bq.language,
          marks: bq.marks,
          stem: gv.stem,
          options: (gv.options || []).map((o: any, oi: number) => ({
            label: o.label || String(oi + 1),
            text: o.text,
          })),
          correctKey: Array.isArray(gv.correctAnswer)
            ? gv.correctAnswer.join('|')
            : String(gv.correctAnswer),
          strategy: gv.strategy,
        };

        // Step D: Similarity & deterministic checks
        let rawSim = 0.85;
        let maskedSim = 0.95;
        if (this.originality) {
          const sim = await this.originality.comparePair(
            { stem: bq.stem, options: bq.options.map((o) => o.text) },
            { stem: variantInput.stem, options: variantInput.options.map((o) => o.text) },
          );
          rawSim = sim.rawSimilarity;
          maskedSim = sim.maskedSimilarity;
        }

        let maxSiblingRaw = 0;
        const siblings = siblingVariantsByPos.get(bq.position) || [];
        if (this.originality && siblings.length > 0) {
          for (const sib of siblings) {
            const s = await this.originality.comparePair(sib, {
              stem: variantInput.stem,
              options: variantInput.options.map((o) => o.text),
            });
            if (s.rawSimilarity > maxSiblingRaw) maxSiblingRaw = s.rawSimilarity;
          }
        }

        const detRes = checkVariantDeterministic(
          {
            type: bq.type,
            language: bq.language,
            marks: bq.marks,
            stem: bq.stem,
            options: bq.options,
            correctKey: bq.correctKey,
          },
          variantInput,
          policy,
          {
            rawSimilarityToBase: rawSim,
            maskedSimilarityToBase: maskedSim,
            maxSiblingRawSimilarity: maxSiblingRaw,
            originalityRisk: 'NONE',
          },
        );

        let solveResults: VariantSolveResult[] = [];
        let equivResults: VariantEquivalenceRun[] = [];

        if (detRes.passed) {
          // Step V1: Blind verification solves with freshly shuffled options, NEVER sending the key
          for (let sIdx = 0; sIdx < policy.verifySolves; sIdx++) {
            try {
              const shuffledOpts =
                variantInput.type === 'INTEGER'
                  ? []
                  : seededFisherYates(
                      variantInput.options,
                      seedHex,
                      `v1|${setCode}|${bq.position}|${attempt}|${sIdx}`,
                    ).map((o, idx) => ({ label: String(idx + 1), text: o.text }));

              const solveRes = await this.aiGateway!.solve({
                requestId: `${requestId}:${setCode}:${bq.position}:a${attempt}:s${sIdx}`,
                examScope: examId,
                runIndex: sIdx,
                provider: verifyProvider,
                question: {
                  type: variantInput.type,
                  stem: variantInput.stem,
                  options: shuffledOpts,
                  language: variantInput.language,
                },
              });

              let mappedAnswer = String(solveRes.result.answer);
              if (variantInput.type === 'MCQ_SINGLE' && shuffledOpts.length > 0) {
                const chosenShuffled = shuffledOpts.find((o) => o.label === mappedAnswer);
                if (chosenShuffled) {
                  const origOpt = variantInput.options.find(
                    (o) => o.text === chosenShuffled.text,
                  );
                  if (origOpt) mappedAnswer = origOpt.label;
                }
              }
              solveResults.push({ status: 'OK', answer: mappedAnswer });
            } catch (err: any) {
              const code = err?.code || '';
              solveResults.push({
                status:
                  code === 'INVALID_MODEL_OUTPUT' || code === 'SCHEMA_VALIDATION_FAILED'
                    ? 'INVALID_OUTPUT'
                    : 'AI_UNAVAILABLE',
              });
            }
          }

          // Step V2: Equivalence review (no key labels)
          for (let eIdx = 0; eIdx < policy.equivalenceRuns; eIdx++) {
            try {
              const eqRes = await this.aiGateway!.equivalenceReview({
                requestId: `${requestId}:${setCode}:${bq.position}:a${attempt}:e${eIdx}`,
                examScope: examId,
                provider: verifyProvider,
                base: {
                  type: bq.type,
                  stem: bq.stem,
                  options: bq.options,
                  language: bq.language,
                },
                variant: {
                  type: variantInput.type,
                  stem: variantInput.stem,
                  options: variantInput.options,
                  language: variantInput.language,
                },
              });
              equivResults.push({ status: 'OK', ...eqRes.result });
            } catch (err: any) {
              const code = err?.code || '';
              equivResults.push({
                status:
                  code === 'INVALID_MODEL_OUTPUT' || code === 'SCHEMA_VALIDATION_FAILED'
                    ? 'INVALID_OUTPUT'
                    : 'AI_UNAVAILABLE',
              });
            }
          }
        }

        const decision = decideVariant(
          policy,
          detRes,
          solveResults,
          equivResults,
          variantInput.correctKey,
        );

        if (decision.decision === 'HOLD') {
          await this.audit.log({
            actorId: adminId,
            action: 'VARIANT_GENERATION_HELD',
            targetType: 'PAPER',
            targetId: paperId,
            metadata: { setCode, position: bq.position, reasonCodes: decision.reasonCodes },
          });
          return { status: 'HOLD', reason: decision.reasonCodes.join(',') };
        }

        if (decision.decision === 'ACCEPT') {
          const variantHash = crypto
            .createHash('sha256')
            .update(JSON.stringify({ stem: variantInput.stem, options: variantInput.options }))
            .digest('hex');

          const enc = await this.cryptoService.encrypt(
            JSON.stringify({
              stem: variantInput.stem,
              options: variantInput.options,
              correctKey: variantInput.correctKey,
              strategy: gv.strategy,
              changeSummary: gv.changeSummary,
            }),
            aad,
          );

          await (this.prisma as any).variantWorkItem.upsert({
            where: {
              requestId_setCode_position: { requestId, setCode, position: bq.position },
            },
            create: {
              requestId,
              paperId,
              setCode,
              position: bq.position,
              baseVersionId: bq.versionId,
              status: 'ACCEPTED',
              attemptsUsed: attempt,
              encryptedPayload: enc.ciphertext,
              nonce: enc.nonce,
              tag: enc.tag,
              wrappedKey: enc.wrappedKey,
              keyId: enc.keyId,
              deterministicResult: detRes as any,
              solveResults: solveResults as any,
              equivalenceResults: equivResults as any,
              decision: 'ACCEPT',
              reasonCodes: [],
              variantHash,
              strategy: gv.strategy,
              isFallback: false,
            },
            update: {
              status: 'ACCEPTED',
              attemptsUsed: attempt,
              encryptedPayload: enc.ciphertext,
              nonce: enc.nonce,
              tag: enc.tag,
              wrappedKey: enc.wrappedKey,
              keyId: enc.keyId,
              deterministicResult: detRes as any,
              solveResults: solveResults as any,
              equivalenceResults: equivResults as any,
              decision: 'ACCEPT',
              reasonCodes: [],
              variantHash,
              strategy: gv.strategy,
              isFallback: false,
            },
          });

          await this.audit.log({
            actorId: adminId,
            action: 'VARIANT_ACCEPTED',
            targetType: 'PAPER',
            targetId: paperId,
            metadata: { setCode, position: bq.position, attempt, strategy: gv.strategy },
          });

          const list = siblingVariantsByPos.get(bq.position) || [];
          list.push({
            stem: variantInput.stem,
            options: variantInput.options.map((o) => o.text),
          });
          siblingVariantsByPos.set(bq.position, list);

          variantsGenerated++;
          const timeVar = Math.round(bq.timeSeconds * decision.medianTimeRatio);
          return {
            status: 'OK',
            delta: decision.medianDifficultyDelta,
            timeVar,
            item: {
              ...bq,
              stem: variantInput.stem,
              options: variantInput.options,
              correctKey: variantInput.correctKey,
              isVariant: true,
              isFallback: false,
              variantHash,
              strategy: gv.strategy,
              verificationSummary: {
                attemptsUsed: attempt,
                medianDifficultyDelta: decision.medianDifficultyDelta,
                medianTimeRatio: decision.medianTimeRatio,
              },
            },
          };
        }

        // REJECT
        failedReasonCodes = decision.reasonCodes;
        await this.audit.log({
          actorId: adminId,
          action: 'VARIANT_REJECTED',
          targetType: 'PAPER',
          targetId: paperId,
          metadata: { setCode, position: bq.position, attempt, reasonCodes: failedReasonCodes },
        });
      }

      // Exhausted variantMaxAttempts
      if (policy.variantFailureAction === 'FALLBACK_TO_BASE') {
        const nextFallbackPct = ((fallbacksUsed + 1) / Math.max(1, totalVariantsNeeded)) * 100;
        if (nextFallbackPct <= policy.maxFallbackPercent) {
          fallbacksUsed++;
          await this.audit.log({
            actorId: adminId,
            action: 'VARIANT_FALLBACK_USED',
            targetType: 'PAPER',
            targetId: paperId,
            metadata: { setCode, position: bq.position, fallbacksUsed },
          });
          return {
            status: 'OK',
            delta: 0,
            timeVar: bq.timeSeconds,
            item: {
              ...bq,
              isVariant: false,
              isFallback: true,
              variantHash: null,
              strategy: null,
              verificationSummary: null,
            },
          };
        }
      }

      return {
        status: 'FAILED',
        reason: `Variant generation failed at set ${setCode} pos ${bq.position}: ${failedReasonCodes.join(', ')}`,
      };
    };

    const equivalenceMetrics: Record<string, { meanDifficultyDelta: number; timePercentDiff: number }> =
      {};
    const baseMeanDiff =
      baseQuestions.reduce((acc, q) => acc + q.difficulty, 0) / Math.max(1, baseQuestions.length);
    const baseTotalTime = baseQuestions.reduce((acc, q) => acc + q.timeSeconds, 0);

    for (const setCode of setCodes) {
      if (baseAsSetA && setCode === 'A') {
        sets[setCode] = baseQuestions.map((bq) => ({
          ...bq,
          isVariant: false,
          isFallback: false,
          variantHash: null,
          strategy: null,
          verificationSummary: null,
        }));
        equivalenceMetrics[setCode] = { meanDifficultyDelta: 0, timePercentDiff: 0 };
        continue;
      }

      const setItems: ProducedSetItem[] = [];
      for (const bq of baseQuestions) {
        const res = await generateOnePosition(setCode, bq, 0);
        if (res.status === 'HOLD') {
          return {
            status: 'HOLD',
            reason: res.reason,
            sets: {},
            variantsGenerated,
            attemptsUsed: totalAttempts,
            retries: totalRetries,
            fallbacksUsed,
            verificationModelDistinct,
            equivalenceMetrics,
          };
        }
        if (res.status === 'FAILED') {
          return {
            status: 'FAILED',
            reason: res.reason,
            sets: {},
            variantsGenerated,
            attemptsUsed: totalAttempts,
            retries: totalRetries,
            fallbacksUsed,
            verificationModelDistinct,
            equivalenceMetrics,
          };
        }
        setItems.push(res.item);
        equivalenceDeltasBySetAndPos.set(`${setCode}:${bq.position}`, {
          delta: res.delta,
          timeVar: res.timeVar,
        });
      }

      // Paper/Set-level equivalence check
      let eqCheck = checkSetEquivalence(
        {
          baseDifficultyMean: baseMeanDiff,
          baseTotalTimeSeconds: baseTotalTime,
          setItems: setItems.map((it) => {
            const m = equivalenceDeltasBySetAndPos.get(`${setCode}:${it.position}`) || {
              delta: 0,
              timeVar: it.timeSeconds,
            };
            return {
              position: it.position,
              baseDifficulty: it.difficulty,
              difficultyDelta: m.delta,
              baseTimeSeconds: it.timeSeconds,
              timeVariantSeconds: m.timeVar,
            };
          }),
        },
        policy.setMeanDifficultyTolerance,
        policy.setTimeTolerancePercent,
      );

      if (!eqCheck.valid) {
        // Regenerate up to 10% worst positions
        for (const pos of eqCheck.worstPositions) {
          const bq = baseQuestions.find((q) => q.position === pos);
          if (!bq) continue;
          const regen = await generateOnePosition(setCode, bq, 100);
          if (regen.status === 'OK') {
            const idx = setItems.findIndex((x) => x.position === pos);
            if (idx >= 0) setItems[idx] = regen.item;
            equivalenceDeltasBySetAndPos.set(`${setCode}:${pos}`, {
              delta: regen.delta,
              timeVar: regen.timeVar,
            });
          }
        }

        eqCheck = checkSetEquivalence(
          {
            baseDifficultyMean: baseMeanDiff,
            baseTotalTimeSeconds: baseTotalTime,
            setItems: setItems.map((it) => {
              const m = equivalenceDeltasBySetAndPos.get(`${setCode}:${it.position}`) || {
                delta: 0,
                timeVar: it.timeSeconds,
              };
              return {
                position: it.position,
                baseDifficulty: it.difficulty,
                difficultyDelta: m.delta,
                baseTimeSeconds: it.timeSeconds,
                timeVariantSeconds: m.timeVar,
              };
            }),
          },
          policy.setMeanDifficultyTolerance,
          policy.setTimeTolerancePercent,
        );

        if (!eqCheck.valid) {
          return {
            status: 'FAILED',
            reason: `Set ${setCode} equivalence check failed after 10% regeneration`,
            sets: {},
            variantsGenerated,
            attemptsUsed: totalAttempts,
            retries: totalRetries,
            fallbacksUsed,
            verificationModelDistinct,
            equivalenceMetrics,
          };
        }
      }

      equivalenceMetrics[setCode] = {
        meanDifficultyDelta: eqCheck.meanDifficultyDelta,
        timePercentDiff: eqCheck.timePercentDiff,
      };
      await this.audit.log({
        actorId: adminId,
        action: 'SET_EQUIVALENCE_COMPUTED',
        targetType: 'PAPER',
        targetId: paperId,
        metadata: { setCode, ...equivalenceMetrics[setCode] },
      });

      sets[setCode] = setItems;
    }

    await this.audit.log({
      actorId: adminId,
      action: 'VARIANT_PHASE_COMPLETED',
      targetType: 'PAPER',
      targetId: paperId,
      metadata: { variantsGenerated, totalAttempts, totalRetries, fallbacksUsed },
    });

    return {
      status: 'COMPLETED',
      sets,
      variantsGenerated,
      attemptsUsed: totalAttempts,
      retries: totalRetries,
      fallbacksUsed,
      verificationModelDistinct,
      equivalenceMetrics,
    };
  }

  /**
   * Crypto-erase all VariantWorkItems for a paper on SEAL, CANCEL, or FAIL.
   */
  async destroyWorkArea(paperId: string, requestId: string, actorId: string): Promise<void> {
    const res = await (this.prisma as any).variantWorkItem.deleteMany({
      where: { paperId },
    });
    await this.audit.log({
      actorId,
      action: 'WORK_AREA_DESTROYED',
      targetType: 'PAPER',
      targetId: paperId,
      metadata: { requestId, deletedCount: res?.count ?? 0 },
    });
  }
}
