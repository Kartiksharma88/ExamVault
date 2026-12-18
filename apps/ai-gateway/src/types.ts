import { z } from 'zod';

export const PROMPT_TEMPLATE_VERSION = 'v1.0.0';

export const ProviderTypeSchema = z.enum(['MOCK', 'LOCAL']);
export type ProviderType = z.infer<typeof ProviderTypeSchema>;

export const QuestionTypeSchema = z.enum(['MCQ_SINGLE', 'MCQ_MULTI', 'INTEGER']);
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

export const AiCheckTypeSchema = z.enum([
  'ANSWER_CORRECTNESS',
  'TOPIC_FIT',
  'DIFFICULTY_AND_TIME',
  'CLARITY_AMBIGUITY',
  'OPTION_QUALITY',
  'LANGUAGE',
]);
export type AiCheckType = z.infer<typeof AiCheckTypeSchema>;

export const AiFlagSeveritySchema = z.enum(['HIGH', 'MEDIUM', 'LOW']);
export type AiFlagSeverity = z.infer<typeof AiFlagSeveritySchema>;

export const AiFlagSchema = z.object({
  severity: AiFlagSeveritySchema,
  code: z.string().min(1).max(64),
  check: AiCheckTypeSchema.optional(),
  summary: z.string().min(1).max(500),
});
export type AiFlag = z.infer<typeof AiFlagSchema>;

export const ProviderRuntimeConfigSchema = z.object({
  providerType: ProviderTypeSchema,
  baseUrl: z.string().url().optional(),
  modelId: z.string().min(1).max(128),
  modelVersion: z.string().min(1).max(128),
  apiKeyRef: z.string().min(1).max(128).optional(),
  timeoutMs: z.number().int().min(500).max(300000).default(60000),
  maxTokens: z.number().int().min(64).max(8192).default(1500),
  temperature: z.number().min(0).max(1).default(0),
});
export type ProviderRuntimeConfig = z.infer<typeof ProviderRuntimeConfigSchema>;

// Minimum data only (P2): no user IDs, humanId, internal UUIDs, or policy data
export const MinimalQuestionPayloadSchema = z.object({
  type: QuestionTypeSchema,
  stem: z.string().min(1).max(10000),
  options: z
    .array(
      z.object({
        label: z.string().min(1).max(4),
        text: z.string().min(1).max(5000),
      }),
    )
    .optional(),
  subjectName: z.string().min(1).max(255).optional(),
  topicName: z.string().min(1).max(255).optional(),
  cognitiveLevel: z.string().min(1).max(64).optional(),
  language: z.string().min(1).max(32).default('EN'),
});
export type MinimalQuestionPayload = z.infer<typeof MinimalQuestionPayloadSchema>;

export const SolveRequestSchema = z.object({
  requestId: z.string().min(1).max(128),
  examScope: z.string().min(1).max(128).default('global'),
  runIndex: z.number().int().min(0).max(10).default(0),
  provider: ProviderRuntimeConfigSchema,
  question: MinimalQuestionPayloadSchema,
});
export type SolveRequest = z.infer<typeof SolveRequestSchema>;

export const SolveOutputSchema = z.object({
  answer: z.union([z.string(), z.array(z.string()), z.number().int()]),
  confidence: z.number().min(0).max(1),
  estimatedDifficulty: z.number().min(0).max(100),
  estimatedTimeSeconds: z.number().int().min(10).max(3600),
  reasoningSummary: z.string().min(1).max(2000),
});
export type SolveOutput = z.infer<typeof SolveOutputSchema>;

export const ReviewRequestSchema = z.object({
  requestId: z.string().min(1).max(128),
  examScope: z.string().min(1).max(128).default('global'),
  provider: ProviderRuntimeConfigSchema,
  question: MinimalQuestionPayloadSchema,
  checks: z.array(AiCheckTypeSchema).min(1),
  topicNames: z.array(z.string().min(1).max(255)).optional(),
});
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;

export const ReviewOutputSchema = z.object({
  flags: z.array(AiFlagSchema),
  bestFitTopic: z.string().min(1).max(255).optional(),
  topicConfidence: z.number().min(0).max(1).optional(),
  topicFitScore: z.number().min(0).max(1),
  clarityScore: z.number().min(0).max(1),
  languageScore: z.number().min(0).max(1),
  estimatedDifficulty: z.number().min(0).max(100),
  estimatedTimeSeconds: z.number().int().min(10).max(3600),
  summary: z.string().min(1).max(300),
});
export type ReviewOutput = z.infer<typeof ReviewOutputSchema>;

export const GenerateRequestSchema = z.object({
  requestId: z.string().min(1).max(128),
  examScope: z.string().min(1).max(128).default('global'),
  provider: ProviderRuntimeConfigSchema,
  spec: z.object({
    subjectName: z.string().min(1).max(255),
    topicName: z.string().min(1).max(255).optional(),
    type: QuestionTypeSchema,
    targetDifficulty: z.number().min(0).max(100),
    cognitiveLevel: z.string().min(1).max(64),
    language: z.string().min(1).max(32).default('EN'),
    count: z.number().int().min(1).max(10).default(1),
    seedConcept: z.string().max(1000).optional(),
  }),
});
export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;

export const GeneratedQuestionItemSchema = z.object({
  type: QuestionTypeSchema,
  stem: z.string().min(10).max(10000),
  options: z
    .array(
      z.object({
        label: z.string().min(1).max(4),
        text: z.string().min(1).max(5000),
      }),
    )
    .optional(),
  correctAnswer: z.union([z.string(), z.array(z.string()), z.number().int()]),
  solution: z.string().min(5).max(10000),
  estimatedDifficulty: z.number().min(0).max(100),
  estimatedTimeSeconds: z.number().int().min(10).max(3600),
});
export type GeneratedQuestionItem = z.infer<typeof GeneratedQuestionItemSchema>;

export const GenerateOutputSchema = z.object({
  questions: z.array(GeneratedQuestionItemSchema).min(1),
});
export type GenerateOutput = z.infer<typeof GenerateOutputSchema>;

export const VariantStrategySchema = z.enum([
  'VALUE_CHANGE',
  'OPTION_CHANGE',
  'CONTEXT_CHANGE',
  'COMBINED',
]);

export const GenerateVariantRequestSchema = z.object({
  requestId: z.string().min(1).max(128),
  examScope: z.string().min(1).max(128).default('global'),
  provider: ProviderRuntimeConfigSchema,
  seed: z.number().int().min(0).default(0),
  allowedStrategies: z.array(VariantStrategySchema).optional(),
  failedReasonCodes: z.array(z.string().max(64)).optional(),
  mockMode: z.string().max(64).optional(),
  question: z.object({
    type: QuestionTypeSchema,
    stem: z.string().min(1).max(10000),
    options: z
      .array(
        z.object({
          label: z.string().min(1).max(8),
          text: z.string().min(1).max(5000),
        }),
      )
      .default([]),
    correctAnswer: z.union([z.string(), z.array(z.string()), z.number().int()]),
    solution: z.string().max(10000).optional(),
    language: z.string().min(1).max(32).default('EN'),
  }),
});
export type GenerateVariantRequest = z.infer<typeof GenerateVariantRequestSchema>;

export const GenerateVariantOutputSchema = z.object({
  stem: z.string().min(1).max(10000),
  options: z
    .array(
      z.object({
        label: z.string().min(1).max(8),
        text: z.string().min(1).max(5000),
      }),
    )
    .default([]),
  correctAnswer: z.union([z.string(), z.array(z.string()), z.number().int()]),
  solution: z.string().max(10000).default(''),
  strategy: VariantStrategySchema,
  changeSummary: z.string().min(1).max(200),
});
export type GenerateVariantOutput = z.infer<typeof GenerateVariantOutputSchema>;

export const EquivalenceFlagSchema = z.enum([
  'CHANGED_CONCEPT',
  'EASIER',
  'HARDER',
  'AMBIGUOUS',
  'MISSING_INFORMATION',
  'UNSOLVABLE',
]);

export const EquivalenceReviewRequestSchema = z.object({
  requestId: z.string().min(1).max(128),
  examScope: z.string().min(1).max(128).default('global'),
  provider: ProviderRuntimeConfigSchema,
  base: MinimalQuestionPayloadSchema,
  variant: MinimalQuestionPayloadSchema,
});
export type EquivalenceReviewRequest = z.infer<typeof EquivalenceReviewRequestSchema>;

export const EquivalenceReviewOutputSchema = z.object({
  sameConcept: z.boolean(),
  sameQuestionType: z.boolean(),
  difficultyBase: z.number().min(0).max(100),
  difficultyVariant: z.number().min(0).max(100),
  timeBase: z.number().int().min(1).max(3600),
  timeVariant: z.number().int().min(1).max(3600),
  flags: z.array(EquivalenceFlagSchema),
});
export type EquivalenceReviewOutput = z.infer<typeof EquivalenceReviewOutputSchema>;

export interface GenerateVariantResponse {
  result: GenerateVariantOutput;
  meta: ProviderMetadata;
}

export interface EquivalenceReviewResponse {
  result: EquivalenceReviewOutput;
  meta: ProviderMetadata;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ProviderMetadata {
  providerType: ProviderType;
  modelId: string;
  modelVersion: string;
  promptTemplateVersion: string;
  paramsHash: string;
  latencyMs: number;
  usage: TokenUsage;
}

export interface SolveResponse {
  result: SolveOutput;
  meta: ProviderMetadata;
}

export interface ReviewResponse {
  result: ReviewOutput;
  meta: ProviderMetadata;
}

export interface GenerateResponse {
  result: GenerateOutput;
  meta: ProviderMetadata;
}

export interface HealthResponse {
  status: 'OK' | 'DEGRADED' | 'DOWN';
  providerType: ProviderType;
  modelId?: string;
  latencyMs: number;
  details?: string;
}

export interface AiProvider {
  readonly providerType: ProviderType;
  solve(input: SolveRequest): Promise<SolveResponse>;
  review(input: ReviewRequest): Promise<ReviewResponse>;
  generate(input: GenerateRequest): Promise<GenerateResponse>;
  generateVariant?(input: GenerateVariantRequest): Promise<GenerateVariantResponse>;
  equivalenceReview?(input: EquivalenceReviewRequest): Promise<EquivalenceReviewResponse>;
  health(config?: ProviderRuntimeConfig): Promise<HealthResponse>;
}

const UNPINNED_ALIASES = new Set(['latest', 'auto', 'default', 'current', '*', 'main', 'edge']);

export function assertModelPinned(modelId: string, modelVersion: string): void {
  const id = modelId.trim().toLowerCase();
  const ver = modelVersion.trim().toLowerCase();
  if (!id || !ver) {
    throw new Error('UNPINNED_MODEL: modelId and modelVersion are required');
  }
  if (UNPINNED_ALIASES.has(ver) || id.endsWith(':latest')) {
    throw new Error(`UNPINNED_MODEL: Refusing unpinned model alias (${modelId}@${modelVersion})`);
  }
}
