import { Injectable, Logger } from '@nestjs/common';
import {
  AiAuthorAssistInput,
  convertNaturalTextToLatex,
  detectSpokenSymbolsInText,
  generateLatexFromDescription,
  searchMathSymbols,
} from '@examvault/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AiGovernanceService } from './ai-governance.service';

export interface AuthorAssistSuggestion {
  id: string;
  name: string;
  unicode: string;
  latex: string;
  wrappedLatex: string;
  description: string;
}

export interface AuthorAssistResponse {
  formattedText: string;
  latexSnippet: string;
  suggestions: AuthorAssistSuggestion[];
  detectedWords: Array<{
    start: number;
    end: number;
    matchedText: string;
    symbolId: string;
    name: string;
    unicode: string;
    wrappedLatex: string;
  }>;
  source: 'AI_MODEL' | 'SMART_ENGINE';
  changed: boolean;
}

@Injectable()
export class AiAuthorAssistService {
  private readonly logger = new Logger(AiAuthorAssistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly governance: AiGovernanceService,
  ) {}

  private toSuggestion(entry: ReturnType<typeof searchMathSymbols>[number]): AuthorAssistSuggestion {
    return {
      id: entry.id,
      name: entry.name,
      unicode: entry.unicode,
      latex: entry.latex,
      wrappedLatex: entry.wrappedLatex,
      description: entry.description,
    };
  }

  /**
   * Resolves an active non-MOCK OpenAI-compatible provider only if explicitly configured
   * and permitted by environment policy / dual-admin attestation.
   */
  private async tryLlmAssist(input: AiAuthorAssistInput): Promise<{ formattedText: string; latexSnippet: string } | null> {
    if (await this.governance.isKillSwitchActive()) {
      return null;
    }

    let baseUrl: string | undefined;
    let modelId: string | undefined;
    let apiKey: string | undefined;
    let providerType: 'LOCAL' | 'HOSTED' = 'HOSTED';

    const dbProvider = await this.prisma.aiProviderConfig
      .findFirst({
        where: { isEnabled: true, providerType: { in: ['LOCAL', 'HOSTED'] } },
        orderBy: [{ providerType: 'desc' }, { createdAt: 'desc' }],
      })
      .catch(() => null);

    if (dbProvider) {
      try {
        const cfg = await this.governance.toRuntimeConfig(dbProvider.id);
        baseUrl = cfg.baseUrl;
        modelId = cfg.modelId;
        providerType = dbProvider.providerType === 'LOCAL' ? 'LOCAL' : 'HOSTED';
        apiKey = cfg.apiKeyRef ? process.env[cfg.apiKeyRef] : undefined;
      } catch {
        return null;
      }
    } else if (
      (process.env.AI_LOCAL_ENABLED || 'true').toLowerCase() !== 'false' &&
      process.env.AI_LOCAL_BASE_URL &&
      process.env.AI_LOCAL_MODEL_ID
    ) {
      baseUrl = process.env.AI_LOCAL_BASE_URL;
      modelId = process.env.AI_LOCAL_MODEL_ID;
      providerType = 'LOCAL';
    } else if (
      process.env.AI_ENV_PROVIDER_ENABLED === 'true' &&
      process.env.AI_HOSTED_BASE_URL &&
      process.env.AI_HOSTED_MODEL_ID &&
      process.env.AI_HOSTED_API_KEY &&
      process.env.AI_HOSTED_API_KEY !== 'replace-with-your-provider-api-key'
    ) {
      baseUrl = process.env.AI_HOSTED_BASE_URL;
      modelId = process.env.AI_HOSTED_MODEL_ID;
      apiKey = process.env.AI_HOSTED_API_KEY;
      providerType = 'HOSTED';
    }

    if (!baseUrl || !modelId) return null;

    // Respect AI_HOSTED_ALLOWLIST for external hosts; allow private/Docker hosts for LOCAL
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(baseUrl);
    } catch {
      return null;
    }
    const hostname = parsedUrl.hostname.toLowerCase();
    const isLocalHost =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname === 'host.docker.internal' ||
      (providerType === 'LOCAL' && /^[a-z0-9-]+$/i.test(hostname) && !hostname.includes('.'));
    if (!isLocalHost) {
      if (providerType === 'LOCAL') return null;
      const allowlist = (process.env.AI_HOSTED_ALLOWLIST || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (
        allowlist.length === 0 ||
        (!allowlist.includes(hostname) && !allowlist.includes(parsedUrl.host.toLowerCase()))
      ) {
        return null;
      }
      if (!apiKey) return null;
    }

    const cleanBase = baseUrl.replace(/\/+$/, '');
    const endpoint =
      cleanBase.endsWith('/chat/completions') ||
      cleanBase.endsWith('/gateway/llm/chat') ||
      cleanBase.endsWith('/chat')
        ? cleanBase
        : `${cleanBase}/v1/chat/completions`;

    const subjectHint = input.context?.subjectName ? `Subject: ${input.context.subjectName}. ` : '';
    const systemPrompt =
      input.mode === 'generate_formula'
        ? `You convert a teacher's plain-English description of a math/physics/chemistry symbol or formula into KaTeX-compatible LaTeX. ${subjectHint}Return ONLY valid JSON: {"latex": "<raw LaTeX without outer $>", "wrapped": "<LaTeX wrapped in $...$ or $$...$$>"}.`
        : `You help an exam author convert plain-English math/science text into clean text with KaTeX-compatible LaTeX ($...$ for inline, $$...$$ for display). Preserve all normal English words and existing valid $...$ blocks; only convert mathematical symbols, Greek letters (e.g. pi -> $\\pi$), roots, fractions, equations, and units. ${subjectHint}Return ONLY valid JSON: {"formattedText": "<converted text>"}.`;

    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: modelId,
          temperature: 0.1,
          max_tokens: 600,
          store: false,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: input.input },
          ],
        }),
        signal: AbortSignal.timeout(providerType === 'LOCAL' ? 60000 : 15000),
      });

      if (!res.ok) return null;
      const json = (await res.json()) as any;
      const rawContent: string = json?.choices?.[0]?.message?.content || json?.message?.content || '';
      if (!rawContent) return null;

      const fenced = rawContent.match(/```(?:json)?\s*([\s\S]*?)```/i);
      const jsonText = (fenced?.[1] || rawContent).trim();
      const firstBrace = jsonText.indexOf('{');
      const lastBrace = jsonText.lastIndexOf('}');
      if (firstBrace < 0 || lastBrace <= firstBrace) return null;

      const parsed = JSON.parse(jsonText.slice(firstBrace, lastBrace + 1));
      if (input.mode === 'generate_formula' && typeof parsed.wrapped === 'string') {
        return {
          formattedText: parsed.wrapped,
          latexSnippet: typeof parsed.latex === 'string' ? parsed.latex : parsed.wrapped,
        };
      }
      if (typeof parsed.formattedText === 'string' && parsed.formattedText.trim()) {
        return {
          formattedText: parsed.formattedText,
          latexSnippet: parsed.formattedText,
        };
      }
      return null;
    } catch (err: any) {
      this.logger.debug(`LLM author-assist fallback to smart engine: ${err?.message || 'error'}`);
      return null;
    }
  }

  async assist(input: AiAuthorAssistInput): Promise<AuthorAssistResponse> {
    if (input.mode === 'suggest_symbols') {
      const matches = searchMathSymbols(input.input, 8);
      const detected = detectSpokenSymbolsInText(input.input).map((d) => ({
        start: d.start,
        end: d.end,
        matchedText: d.matchedText,
        symbolId: d.entry.id,
        name: d.entry.name,
        unicode: d.entry.unicode,
        wrappedLatex: d.entry.wrappedLatex,
      }));

      return {
        formattedText: input.input,
        latexSnippet: matches[0]?.wrappedLatex || '',
        suggestions: matches.map((m) => this.toSuggestion(m)),
        detectedWords: detected,
        source: 'SMART_ENGINE',
        changed: false,
      };
    }

    // Try live LLM first if configured & attested; otherwise deterministic smart engine runs immediately
    const llmResult = await this.tryLlmAssist(input);

    if (input.mode === 'generate_formula') {
      const local = generateLatexFromDescription(input.input);
      const formattedText = llmResult?.formattedText || local.wrappedLatex;
      const latexSnippet = llmResult?.latexSnippet || local.latex;
      return {
        formattedText,
        latexSnippet,
        suggestions: local.suggestions.map((m) => this.toSuggestion(m)),
        detectedWords: [],
        source: llmResult ? 'AI_MODEL' : 'SMART_ENGINE',
        changed: formattedText !== input.input,
      };
    }

    // mode === 'convert_text'
    const localConverted = convertNaturalTextToLatex(input.input);
    const formattedText = llmResult?.formattedText || localConverted.formattedText;
    const detected = detectSpokenSymbolsInText(input.input).map((d) => ({
      start: d.start,
      end: d.end,
      matchedText: d.matchedText,
      symbolId: d.entry.id,
      name: d.entry.name,
      unicode: d.entry.unicode,
      wrappedLatex: d.entry.wrappedLatex,
    }));

    return {
      formattedText,
      latexSnippet: formattedText,
      suggestions: detected.map((d) => ({
        id: d.symbolId,
        name: d.name,
        unicode: d.unicode,
        latex: d.wrappedLatex.replace(/^\$+|\$+$/g, ''),
        wrappedLatex: d.wrappedLatex,
        description: `Detected "${d.matchedText}"`,
      })),
      detectedWords: detected,
      source: llmResult ? 'AI_MODEL' : 'SMART_ENGINE',
      changed: formattedText !== input.input,
    };
  }
}
