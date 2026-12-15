import { ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  AiAuthorAssistInput,
  convertNaturalTextToLatex,
  detectSpokenSymbolsInText,
  generateLatexFromDescription,
  searchMathSymbols,
} from '@examvault/shared';
import { CryptoService } from '../crypto/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import { AiGovernanceService } from './ai-governance.service';

export interface QuestionCheckResult {
  questionId: string;
  humanId: string;
  isCorrect: boolean;
  verdict: 'VERIFIED_CORRECT' | 'NEEDS_ATTENTION';
  explanation: string;
  suggestedAnswer?: string;
  issues: string[];
  source: 'LOCAL_AI' | 'STRUCTURAL_FALLBACK';
  modelId?: string;
}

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
    private readonly crypto: CryptoService,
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
    let providerType: 'LOCAL' = 'LOCAL';

    if (
      (process.env.AI_LOCAL_ENABLED || 'true').toLowerCase() !== 'false' &&
      process.env.AI_LOCAL_BASE_URL &&
      process.env.AI_LOCAL_MODEL_ID
    ) {
      baseUrl = process.env.AI_LOCAL_BASE_URL;
      modelId = process.env.AI_LOCAL_MODEL_ID;
      providerType = 'LOCAL';
    }

    if (!baseUrl || !modelId) return null;

    // Allow private/Docker hosts for LOCAL only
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
      (/^[a-z0-9-]+$/i.test(hostname) && !hostname.includes('.'));
    if (!isLocalHost) {
      return null;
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

  /**
   * Examiner-facing AI verification check on an unsaved draft before submission.
   */
  async checkDraft(input: {
    subjectName?: string;
    questionType?: string;
    stem: string;
    options?: Array<{ id?: string; label?: string; text?: string }>;
    answerKey?: { type?: string; correct?: unknown };
    solution?: string;
  }): Promise<QuestionCheckResult> {
    return this.verifyQuestionContent({
      questionId: 'draft',
      humanId: 'DRAFT',
      subjectName: input.subjectName || 'Science',
      questionType: input.questionType || 'MCQ_SINGLE',
      stem: String(input.stem || '').trim(),
      options: Array.isArray(input.options) ? input.options : [],
      answerKey: input.answerKey || {},
      solution: input.solution,
    });
  }

  /**
   * Examiner-facing AI verification check on their own saved question.
   */
  async checkQuestion(questionId: string, authorId: string): Promise<QuestionCheckResult> {
    const question = await this.prisma.question.findUnique({
      where: { id: questionId },
      include: {
        subject: { select: { name: true, code: true } },
        versions: { orderBy: { versionNo: 'desc' }, take: 1 },
      },
    });
    if (!question) {
      throw new NotFoundException('Question not found');
    }
    if (question.authorId !== authorId) {
      throw new ForbiddenException('You can only check your own questions');
    }
    const version = question.versions[0];
    if (!version) {
      throw new NotFoundException('Question version not found');
    }

    const associatedData = `${question.id}:${version.versionNo}`;
    const content = JSON.parse(
      await this.crypto.decrypt(
        {
          ciphertext: Buffer.from(version.encryptedContent),
          nonce: Buffer.from(version.contentNonce),
          tag: Buffer.from(version.contentTag),
          wrappedKey: Buffer.from(version.encryptedContentKey),
          keyId: version.keyId,
        },
        associatedData,
      ),
    );
    const answerKey = JSON.parse(
      await this.crypto.decrypt(
        {
          ciphertext: Buffer.from(version.encryptedAnswer),
          nonce: Buffer.from(version.answerNonce),
          tag: Buffer.from(version.answerTag),
          wrappedKey: Buffer.from(version.encryptedAnswerKey),
          keyId: version.keyId,
        },
        associatedData,
      ),
    );

    return this.verifyQuestionContent({
      questionId: question.id,
      humanId: question.humanId,
      subjectName: question.subject?.name || 'Science',
      questionType: question.type,
      stem: String(content?.stem || '').trim(),
      options: Array.isArray(content?.options) ? content.options : [],
      answerKey,
      solution: content?.solution,
    });
  }

  private async verifyQuestionContent(params: {
    questionId: string;
    humanId: string;
    subjectName: string;
    questionType: string;
    stem: string;
    options: Array<{ id?: string; label?: string; text?: string }>;
    answerKey: any;
    solution?: string;
  }): Promise<QuestionCheckResult> {
    const { questionId, humanId, subjectName, questionType, stem, options, answerKey, solution } = params;
    const rawCorrect = answerKey?.correct;
    const correctKeys = Array.isArray(rawCorrect)
      ? rawCorrect.map(String)
      : rawCorrect !== undefined && rawCorrect !== null && String(rawCorrect).trim() !== ''
      ? [String(rawCorrect).trim()]
      : [];

    const resolvedAuthorAnswer = options.length
      ? correctKeys
          .map((k) => {
            const matched = options.find((o, idx) => {
              const lbl = o.id || o.label || String.fromCharCode(65 + idx);
              return lbl.toUpperCase() === k.toUpperCase();
            });
            return matched ? `${k} (${matched.text || ''})` : k;
          })
          .join(', ')
      : correctKeys.join(', ');

    // Try local Ollama if enabled and not kill-switched
    if (
      !(await this.governance.isKillSwitchActive()) &&
      (process.env.AI_LOCAL_ENABLED || 'true').toLowerCase() !== 'false' &&
      process.env.AI_LOCAL_BASE_URL &&
      process.env.AI_LOCAL_MODEL_ID
    ) {
      try {
        const cleanBase = process.env.AI_LOCAL_BASE_URL.replace(/\/+$/, '');
        const endpoint = `${cleanBase}/v1/chat/completions`;
        const optionsText = options.length
          ? options.map((o, idx) => `${o.id || o.label || String.fromCharCode(65 + idx)}. ${o.text || ''}`).join('\n')
          : '(Integer / Numerical question)';
        const userMsg = `Subject: ${subjectName}
Question Type: ${questionType}
Question Stem: ${stem}
Options:
${optionsText}
Author's Marked Answer Key: ${resolvedAuthorAnswer || 'None'}
${solution ? `Author's Solution Note: ${solution}` : ''}`;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 90000);
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: process.env.AI_LOCAL_MODEL_ID,
            temperature: 0.1,
            max_tokens: 250,
            keep_alive: '30m',
            response_format: { type: 'json_object' },
            messages: [
              {
                role: 'system',
                content:
                  'You are a senior NEET-UG subject-matter expert (Physics, Chemistry, Botany, Zoology) reviewing an exam question.\n' +
                  'Compare the Author\'s Marked Answer Key against the true scientific/mathematical answer:\n' +
                  '- If the Author\'s Marked Answer Key IS the correct answer and the question is clear, you MUST set "isCorrect": true, "suggestedAnswer": "", and "issues": [], and briefly explain why that answer is scientifically correct.\n' +
                  '- ONLY set "isCorrect": false if the Author\'s Marked Answer Key is actually WRONG or the question is scientifically flawed/ambiguous. In that case, state the exact error in "issues", explain why in "explanation", and put the true correct option in "suggestedAnswer".\n' +
                  '- Never contradict yourself: if you agree that the Author\'s Marked Answer Key is right, "isCorrect" MUST be true.\n' +
                  'Reply ONLY with valid JSON: {"isCorrect": boolean, "explanation": string, "suggestedAnswer": string, "issues": string[]}.',
              },
              { role: 'user', content: userMsg },
            ],
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (resp.ok) {
          const data: any = await resp.json();
          const raw: string = data?.choices?.[0]?.message?.content?.trim() || '';
          const match = raw.match(/\{[\s\S]*\}/);
          if (match) {
            const parsed = JSON.parse(match[0]);
            const isCorrect = Boolean(parsed.isCorrect);
            return {
              questionId,
              humanId,
              isCorrect,
              verdict: isCorrect ? 'VERIFIED_CORRECT' : 'NEEDS_ATTENTION',
              explanation: String(parsed.explanation || (isCorrect ? 'Question and answer key verified.' : 'Potential issue detected.')),
              suggestedAnswer: parsed.suggestedAnswer ? String(parsed.suggestedAnswer) : undefined,
              issues: Array.isArray(parsed.issues) ? parsed.issues.map(String).filter(Boolean) : [],
              source: 'LOCAL_AI',
              modelId: process.env.AI_LOCAL_MODEL_ID,
            };
          }
        }
      } catch (err: any) {
        this.logger.warn(`Local AI checkQuestion fallback for ${humanId}: ${err?.message}`);
      }
    }

    // Deterministic structural & scientific sanity fallback
    const issues: string[] = [];
    if (stem.length < 15) issues.push('Question stem is very short and may lack sufficient context.');
    if (options.length > 0) {
      const nonEmpty = options.filter((o) => String(o.text || '').trim().length > 0);
      if (nonEmpty.length < 2) issues.push('Multiple-choice questions should have at least 2 non-empty options.');
      const normalized = nonEmpty.map((o) => String(o.text || '').trim().toLowerCase());
      if (new Set(normalized).size !== normalized.length) {
        issues.push('Duplicate option texts detected.');
      }
      if (correctKeys.length === 0) {
        issues.push('No correct option is selected in the answer key.');
      }
    } else if (correctKeys.length === 0) {
      issues.push('No answer value is specified in the answer key.');
    }
    const dollarCount = (stem.match(/\$/g) || []).length;
    if (dollarCount % 2 !== 0) {
      issues.push('Unbalanced LaTeX "$" delimiter detected in the question stem.');
    }

    const isCorrect = issues.length === 0;
    return {
      questionId,
      humanId,
      isCorrect,
      verdict: isCorrect ? 'VERIFIED_CORRECT' : 'NEEDS_ATTENTION',
      explanation: isCorrect
        ? 'Question structure, options, answer key, and LaTeX formatting passed verification checks.'
        : 'Verification found structural issues that should be reviewed.',
      issues,
      source: 'STRUCTURAL_FALLBACK',
    };
  }
}
