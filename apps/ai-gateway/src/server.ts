import express, { Request, Response, NextFunction } from 'express';
import * as crypto from 'crypto';
import {
  AiProvider,
  GenerateRequestSchema,
  ProviderRuntimeConfigSchema,
  ProviderType,
  ReviewRequestSchema,
  SolveRequestSchema,
  GenerateVariantRequestSchema,
  EquivalenceReviewRequestSchema,
  assertModelPinned,
} from './types';
import { MockProvider } from './providers/mock.provider';
import { OpenAiCompatibleProvider } from './providers/openai-compatible.provider';
import {
  BudgetTracker,
  CircuitBreaker,
  ConcurrencyLimiter,
  GatewayError,
  SlidingWindowRateLimiter,
  withRetry,
} from './reliability';
import { logGatewayEvent } from './logger';
import { assertNetworkPolicy } from './network-guard';

export interface GatewayRuntimeState {
  killSwitchActive: boolean;
  circuitBreakers: Map<ProviderType, CircuitBreaker>;
  rateLimiter: SlidingWindowRateLimiter;
  budgetTracker: BudgetTracker;
  concurrencyLimiter: ConcurrencyLimiter;
}

export function createGatewayApp(options?: { token?: string }): {
  app: express.Express;
  state: GatewayRuntimeState;
} {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const gatewayToken =
    options?.token ?? process.env.AI_GATEWAY_TOKEN ?? 'examvault_ai_gateway_dev_token';

  const providers: Record<ProviderType, AiProvider> = {
    MOCK: new MockProvider(),
    LOCAL: new OpenAiCompatibleProvider('LOCAL'),
  };

  const state: GatewayRuntimeState = {
    killSwitchActive: process.env.AI_KILL_SWITCH === 'true',
    circuitBreakers: new Map([
      ['MOCK', new CircuitBreaker(5, 30000)],
      ['LOCAL', new CircuitBreaker(5, 30000)],
    ]),
    rateLimiter: new SlidingWindowRateLimiter(),
    budgetTracker: new BudgetTracker(),
    concurrencyLimiter: new ConcurrencyLimiter(),
  };

  // Internal service bearer auth
  const requireGatewayAuth = (req: Request, res: Response, next: NextFunction) => {
    if (req.path === '/health') return next();
    const auth = req.headers.authorization;
    if (!auth || auth !== `Bearer ${gatewayToken}`) {
      return res.status(401).json({ error: 'UNAUTHORIZED', message: 'Invalid gateway token' });
    }
    return next();
  };

  app.use(requireGatewayAuth);

  app.get('/health', async (_req, res) => {
    const mockHealth = await providers.MOCK.health();
    res.json({
      status: state.killSwitchActive ? 'KILL_SWITCH_ACTIVE' : 'OK',
      service: 'ai-gateway',
      killSwitchActive: state.killSwitchActive,
      budget: state.budgetTracker.getStatus(),
      activeConcurrency: state.concurrencyLimiter.getActive(),
      mock: mockHealth,
    });
  });

  app.get('/v1/metrics', (_req, res) => {
    res.json({
      killSwitchActive: state.killSwitchActive,
      budget: state.budgetTracker.getStatus(),
      activeConcurrency: state.concurrencyLimiter.getActive(),
      circuitBreakers: Object.fromEntries(
        Array.from(state.circuitBreakers.entries()).map(([k, v]) => [k, v.getState()]),
      ),
    });
  });

  app.post('/v1/kill-switch', (req, res) => {
    const active = Boolean(req.body?.active);
    state.killSwitchActive = active;
    res.json({ killSwitchActive: state.killSwitchActive });
  });

  async function executeGuarded<T extends { meta: { usage: { promptTokens: number; completionTokens: number; totalTokens: number } } }>(
    operation: 'solve' | 'review' | 'generate' | 'test-connection',
    requestId: string,
    examScope: string,
    providerType: ProviderType,
    modelId: string,
    modelVersion: string,
    maxTokens: number,
    baseUrl: string | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const start = Date.now();
    try {
      if (state.killSwitchActive) {
        throw new GatewayError('KILL_SWITCH_ACTIVE', 'AI kill switch is active; all AI calls are disabled', 503, false);
      }

      assertModelPinned(modelId, modelVersion);
      assertNetworkPolicy(providerType, baseUrl);
      state.budgetTracker.assertWithinBudget(maxTokens);
      state.rateLimiter.consume(examScope);

      const breaker = state.circuitBreakers.get(providerType)!;
      breaker.assertCanCall();

      const result = await state.concurrencyLimiter.run(() =>
        withRetry(async () => {
          try {
            const out = await fn();
            breaker.recordSuccess();
            return out;
          } catch (err) {
            if (err instanceof GatewayError && err.retryable) {
              breaker.recordFailure();
            } else if (!(err instanceof GatewayError)) {
              breaker.recordFailure();
            }
            throw err;
          }
        }),
      );

      state.budgetTracker.recordUsage(result.meta.usage.totalTokens);

      logGatewayEvent({
        requestId,
        operation,
        provider: providerType,
        modelId,
        promptTokens: result.meta.usage.promptTokens,
        completionTokens: result.meta.usage.completionTokens,
        totalTokens: result.meta.usage.totalTokens,
        latencyMs: Date.now() - start,
        status: 'SUCCESS',
      });

      return result;
    } catch (err: any) {
      const code = err instanceof GatewayError ? err.code : 'GATEWAY_ERROR';
      logGatewayEvent({
        requestId,
        operation,
        provider: providerType,
        modelId,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs: Date.now() - start,
        status: code === 'KILL_SWITCH_ACTIVE' || code.startsWith('NETWORK_POLICY') ? 'BLOCKED' : 'ERROR',
        errorCode: code,
      });
      throw err;
    }
  }

  app.post('/v1/solve', async (req, res) => {
    const parsed = SolveRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
    }
    const input = parsed.data;
    try {
      const out = await executeGuarded(
        'solve',
        input.requestId,
        input.examScope,
        input.provider.providerType,
        input.provider.modelId,
        input.provider.modelVersion,
        input.provider.maxTokens,
        input.provider.baseUrl,
        () => providers[input.provider.providerType].solve(input),
      );
      return res.json(out);
    } catch (err: any) {
      const status = err instanceof GatewayError ? err.statusCode : 400;
      return res.status(status).json({ error: err?.code || 'GATEWAY_ERROR', message: err?.message });
    }
  });

  app.post('/v1/review', async (req, res) => {
    const parsed = ReviewRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
    }
    const input = parsed.data;
    try {
      const out = await executeGuarded(
        'review',
        input.requestId,
        input.examScope,
        input.provider.providerType,
        input.provider.modelId,
        input.provider.modelVersion,
        input.provider.maxTokens,
        input.provider.baseUrl,
        () => providers[input.provider.providerType].review(input),
      );
      return res.json(out);
    } catch (err: any) {
      const status = err instanceof GatewayError ? err.statusCode : 400;
      return res.status(status).json({ error: err?.code || 'GATEWAY_ERROR', message: err?.message });
    }
  });

  app.post('/v1/generate', async (req, res) => {
    const parsed = GenerateRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
    }
    const input = parsed.data;
    try {
      const out = await executeGuarded(
        'generate',
        input.requestId,
        input.examScope,
        input.provider.providerType,
        input.provider.modelId,
        input.provider.modelVersion,
        input.provider.maxTokens,
        input.provider.baseUrl,
        () => providers[input.provider.providerType].generate(input),
      );
      return res.json(out);
    } catch (err: any) {
      const status = err instanceof GatewayError ? err.statusCode : 400;
      return res.status(status).json({ error: err?.code || 'GATEWAY_ERROR', message: err?.message });
    }
  });

  app.post('/v1/generate-variant', async (req, res) => {
    const parsed = GenerateVariantRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
    }
    const input = parsed.data;
    const providerImpl = providers[input.provider.providerType];
    if (!providerImpl.generateVariant) {
      return res.status(501).json({ error: 'NOT_IMPLEMENTED', message: 'Provider does not support generateVariant' });
    }
    try {
      const out = await executeGuarded(
        'generate',
        input.requestId,
        input.examScope,
        input.provider.providerType,
        input.provider.modelId,
        input.provider.modelVersion,
        input.provider.maxTokens,
        input.provider.baseUrl,
        () => providerImpl.generateVariant!(input),
      );
      return res.json(out);
    } catch (err: any) {
      const status = err instanceof GatewayError ? err.statusCode : 400;
      return res.status(status).json({ error: err?.code || 'GATEWAY_ERROR', message: err?.message });
    }
  });

  app.post('/v1/equivalence-review', async (req, res) => {
    const parsed = EquivalenceReviewRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
    }
    const input = parsed.data;
    const providerImpl = providers[input.provider.providerType];
    if (!providerImpl.equivalenceReview) {
      return res.status(501).json({ error: 'NOT_IMPLEMENTED', message: 'Provider does not support equivalenceReview' });
    }
    try {
      const out = await executeGuarded(
        'review',
        input.requestId,
        input.examScope,
        input.provider.providerType,
        input.provider.modelId,
        input.provider.modelVersion,
        input.provider.maxTokens,
        input.provider.baseUrl,
        () => providerImpl.equivalenceReview!(input),
      );
      return res.json(out);
    } catch (err: any) {
      const status = err instanceof GatewayError ? err.statusCode : 400;
      return res.status(status).json({ error: err?.code || 'GATEWAY_ERROR', message: err?.message });
    }
  });

  /**
   * Admin "Test connection" uses a hardcoded SYNTHETIC sample question only.
   */
  app.post('/v1/test-connection', async (req, res) => {
    const parsed = ProviderRuntimeConfigSchema.safeParse(req.body?.provider);
    if (!parsed.success) {
      return res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
    }
    const provider = parsed.data;
    const requestId = `test-conn-${crypto.randomUUID()}`;
    try {
      const out = await executeGuarded(
        'test-connection',
        requestId,
        'synthetic-test',
        provider.providerType,
        provider.modelId,
        provider.modelVersion,
        provider.maxTokens,
        provider.baseUrl,
        () =>
          providers[provider.providerType].solve({
            requestId,
            examScope: 'synthetic-test',
            runIndex: 0,
            provider,
            question: {
              type: 'MCQ_SINGLE',
              stem: 'Synthetic connectivity check: What is 2 + 2?',
              options: [
                { label: 'A', text: '4' },
                { label: 'B', text: '3' },
                { label: 'C', text: '5' },
                { label: 'D', text: '6' },
              ],
              subjectName: 'Mathematics',
              language: 'EN',
            },
          }),
      );
      return res.json({
        ok: true,
        providerType: provider.providerType,
        modelId: provider.modelId,
        modelVersion: provider.modelVersion,
        latencyMs: out.meta.latencyMs,
        usage: out.meta.usage,
        syntheticAnswer: out.result.answer,
      });
    } catch (err: any) {
      const status = err instanceof GatewayError ? err.statusCode : 400;
      return res.status(status).json({ ok: false, error: err?.code || 'GATEWAY_ERROR', message: err?.message });
    }
  });

  return { app, state };
}
