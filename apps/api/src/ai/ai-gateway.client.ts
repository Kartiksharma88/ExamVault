import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface GatewayProviderConfig {
  providerType: 'MOCK' | 'LOCAL' | 'HOSTED';
  baseUrl?: string;
  modelId: string;
  modelVersion: string;
  apiKeyRef?: string;
  timeoutMs?: number;
  maxTokens?: number;
  temperature?: number;
}

@Injectable()
export class AiGatewayClient {
  private readonly logger = new Logger(AiGatewayClient.name);

  constructor(private readonly config: ConfigService) {}

  private getBaseUrl(): string {
    return (
      process.env.AI_GATEWAY_URL ||
      this.config.get<string>('AI_GATEWAY_URL') ||
      'http://localhost:8002'
    ).replace(/\/+$/, '');
  }

  private getToken(): string {
    return (
      process.env.AI_GATEWAY_TOKEN ||
      this.config.get<string>('AI_GATEWAY_TOKEN') ||
      'examvault_ai_gateway_dev_token'
    );
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const url = `${this.getBaseUrl()}${path}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.getToken()}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180000),
    });

    const json = (await res.json().catch(() => ({}))) as any;
    if (!res.ok) {
      const code = json?.error || `GATEWAY_HTTP_${res.status}`;
      const msg = json?.message || `AI Gateway returned ${res.status}`;
      const err: any = new Error(`${code}: ${msg}`);
      err.code = code;
      err.statusCode = res.status;
      throw err;
    }
    return json as T;
  }

  async health(): Promise<any> {
    try {
      const res = await fetch(`${this.getBaseUrl()}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return { status: 'DOWN', available: false };
      const data = (await res.json()) as Record<string, any>;
      return { ...data, available: true };
    } catch {
      return { status: 'OFFLINE', available: false };
    }
  }

  async setKillSwitch(active: boolean): Promise<any> {
    return this.post('/v1/kill-switch', { active });
  }

  async testConnection(provider: GatewayProviderConfig): Promise<any> {
    return this.post('/v1/test-connection', { provider });
  }

  async solve(payload: {
    requestId: string;
    examScope: string;
    runIndex: number;
    provider: GatewayProviderConfig;
    question: {
      type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
      stem: string;
      options?: Array<{ label: string; text: string }>;
      subjectName?: string;
      topicName?: string;
      cognitiveLevel?: string;
      language?: string;
    };
  }): Promise<any> {
    return this.post('/v1/solve', payload);
  }

  async review(payload: {
    requestId: string;
    examScope: string;
    provider: GatewayProviderConfig;
    question: {
      type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
      stem: string;
      options?: Array<{ label: string; text: string }>;
      subjectName?: string;
      topicName?: string;
      cognitiveLevel?: string;
      language?: string;
    };
    checks: string[];
    optionalAnswerKey?: {
      type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
      correct: string | string[] | number;
    };
  }): Promise<any> {
    return this.post('/v1/review', payload);
  }

  async generate(payload: {
    requestId: string;
    examScope: string;
    provider: GatewayProviderConfig;
    spec: {
      subjectName: string;
      topicName?: string;
      type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
      targetDifficulty: number;
      cognitiveLevel: string;
      language: string;
      count: number;
      seedConcept?: string;
    };
  }): Promise<any> {
    return this.post('/v1/generate', payload);
  }

  async generateVariant(payload: {
    requestId: string;
    examScope: string;
    provider: GatewayProviderConfig;
    seed: number;
    allowedStrategies?: string[];
    failedReasonCodes?: string[];
    mockMode?: string;
    question: {
      type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
      stem: string;
      options: Array<{ label: string; text: string }>;
      correctAnswer: string | string[] | number;
      solution?: string;
      language?: string;
    };
  }): Promise<any> {
    return this.post('/v1/generate-variant', payload);
  }

  async equivalenceReview(payload: {
    requestId: string;
    examScope: string;
    provider: GatewayProviderConfig;
    base: {
      type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
      stem: string;
      options?: Array<{ label: string; text: string }>;
      language?: string;
    };
    variant: {
      type: 'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER';
      stem: string;
      options?: Array<{ label: string; text: string }>;
      language?: string;
    };
  }): Promise<any> {
    return this.post('/v1/equivalence-review', payload);
  }
}
