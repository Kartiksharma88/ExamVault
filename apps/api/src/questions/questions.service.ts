import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import * as crypto from 'crypto';
import sanitizeHtml from 'sanitize-html';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../crypto/crypto.service';
import { AuditService } from '../audit/audit.service';
import { ScreeningQueue } from '../originality/screening.queue';
import { CreateNewVersionInput, computeCapMetrics } from '@examvault/shared';

interface QuestionContent {
  type: string;
  stem: string;
  options?: { label: string; text: string; imageId?: string }[];
  imageIds?: string[];
  solution?: string;
  language: string;
  _commitmentSalt?: string; // Stored inside encrypted payload
}

interface AnswerKey {
  type: string;
  correct: string | string[] | number;
  tolerance?: number;
}

interface CreateQuestionInput {
  content: QuestionContent;
  answerKey: AnswerKey;
  metadata: {
    subjectId: string;
    topicId?: string;
    subtopicId?: string;
    type: string;
    difficulty: number;
    cognitiveLevel: string;
    marks: number;
    negativeMarks?: number;
    estimatedTimeSeconds: number;
    language?: string;
  };
}

@Injectable()
export class QuestionsService {
  constructor(
    private prisma: PrismaService,
    private crypto: CryptoService,
    private audit: AuditService,
    private screeningQueue: ScreeningQueue,
  ) {}

  /**
   * Create a new question with encrypted content
   */
  async create(input: CreateQuestionInput, authorId: string) {
    const { content, answerKey, metadata } = input;

    // Enforce verified, non-quarantined examiner profile when profile exists
    const profile = await this.prisma.examinerProfile.findUnique({
      where: { userId: authorId },
      select: { status: true, quarantined: true, rejectionReason: true, subjectsOfExpertise: true },
    });
    if (profile) {
      if (profile.quarantined) {
        throw new ForbiddenException('Your examiner account is currently quarantined by administration.');
      }
      if (profile.status === 'REJECTED') {
        throw new ForbiddenException(
          `Your examiner application was rejected by admin${profile.rejectionReason ? `: ${profile.rejectionReason}` : '.'}`,
        );
      }
      if (profile.status !== 'VERIFIED') {
        throw new ForbiddenException(
          'Your examiner application is still in progress and awaiting admin verification.',
        );
      }
    }

    // Section 3.3: Examiner must have an ACTIVE assignment within validity window for this subject
    const now = new Date();
    const activeAssignment = await this.prisma.examinerAssignment.findFirst({
      where: {
        examinerId: authorId,
        subjectId: metadata.subjectId,
        status: 'ACTIVE',
        validFrom: { lte: now },
        validTo: { gte: now },
      },
    });
    if (!activeAssignment) {
      throw new ForbiddenException(
        'No ACTIVE examiner assignment within validity window for this subject. Please await admin selection.',
      );
    }

    // Enforce single-subject specialization (one examiner -> one subject only)
    const authorExpertise = await this.prisma.userSubjectExpertise.findMany({
      where: { userId: authorId, subject: { isActive: true } },
      include: { subject: true },
    });
    if (authorExpertise.length > 0) {
      const allowedSubjectIds = authorExpertise.map((e) => e.subjectId);
      if (!allowedSubjectIds.includes(metadata.subjectId)) {
        const allowedSubjectNames = authorExpertise.map((e) => e.subject.name).join(', ');
        throw new ForbiddenException(
          `Subject category restriction: You are registered as an examiner for ${allowedSubjectNames} only. You cannot submit questions for other subjects.`,
        );
      }
    }
    if (profile && Array.isArray((profile as any).subjectsOfExpertise) && (profile as any).subjectsOfExpertise.length > 0) {
      const targetSubject = await this.prisma.subject.findUnique({
        where: { id: metadata.subjectId },
        select: { code: true, name: true },
      });
      const specs = ((profile as any).subjectsOfExpertise as string[]).map((s) => s.toUpperCase());
      if (targetSubject && !specs.includes(targetSubject.code.toUpperCase()) && !specs.includes(targetSubject.name.toUpperCase())) {
        throw new ForbiddenException(
          `Single-subject restriction: Your specialization is ${specs.join(', ')}. You cannot submit questions for ${targetSubject.name} (${targetSubject.code}).`,
        );
      }
    }

    if ((metadata as any).linkGroupId) {
      const existingGroupQuestion = await this.prisma.question.findFirst({
        where: { linkGroupId: (metadata as any).linkGroupId },
        select: { subjectId: true },
      });
      if (existingGroupQuestion && existingGroupQuestion.subjectId !== metadata.subjectId) {
        throw new BadRequestException(
          'Linked question group violation: all questions sharing a link_group_id must belong to the same subject',
        );
      }
    }

    // Sanitize markdown content (no raw HTML)
    const sanitizedContent = this.sanitizeContent(content);

    // Get subject for human-readable ID
    const subject = await this.prisma.subject.findUniqueOrThrow({
      where: { id: metadata.subjectId },
    });

    // Generate unique human-readable ID and increment sequence atomically
    let humanId = '';
    for (let attempt = 0; attempt < 20; attempt++) {
      const updatedSubject = await this.prisma.subject.update({
        where: { id: subject.id },
        data: { nextSeq: { increment: 1 } },
      });
      const seqNo = updatedSubject.nextSeq - 1;
      const candidate = `EV-${subject.code}-${String(seqNo).padStart(6, '0')}`;
      const exists = await this.prisma.question.findUnique({
        where: { humanId: candidate },
        select: { id: true },
      });
      if (!exists) {
        humanId = candidate;
        break;
      }
    }
    if (!humanId) {
      humanId = `EV-${subject.code}-${Date.now().toString(36).toUpperCase()}`;
    }

    // Create question record
    const question = await this.prisma.question.create({
      data: {
        humanId,
        authorId,
        subjectId: metadata.subjectId,
        topicId: metadata.topicId,
        subtopicId: metadata.subtopicId,
        type: metadata.type as any,
        difficulty: metadata.difficulty,
        cognitiveLevel: metadata.cognitiveLevel as any,
        marks: metadata.marks,
        negativeMarks: metadata.negativeMarks || 0,
        estimatedTime: metadata.estimatedTimeSeconds,
        language: (metadata.language || 'EN') as any,
        linkGroupId: (metadata as any).linkGroupId || null,
        optionOrderLocked: Boolean((metadata as any).optionOrderLocked),
        currentVersion: 1,
      },
    });

    // Compute content commitment
    const canonicalContent = JSON.stringify(sanitizedContent);
    const commitment = this.crypto.computeCommitment(canonicalContent);

    // Embed salt in content for later verification
    const contentWithSalt: QuestionContent = {
      ...sanitizedContent,
      _commitmentSalt: commitment.salt,
    };

    // Associated data for GCM authentication
    const associatedData = `${question.id}:1`;

    // Encrypt content
    const contentEnvelope = await this.crypto.encrypt(
      JSON.stringify(contentWithSalt),
      associatedData,
    );

    // Encrypt answer key separately
    const answerEnvelope = await this.crypto.encrypt(
      JSON.stringify(answerKey),
      associatedData,
    );

    // Create version
    await this.prisma.questionVersion.create({
      data: {
        questionId: question.id,
        versionNo: 1,
        status: 'DRAFT',
        authorId,
        encryptedContent: contentEnvelope.ciphertext,
        contentNonce: contentEnvelope.nonce,
        contentTag: contentEnvelope.tag,
        encryptedContentKey: contentEnvelope.wrappedKey,
        encryptedAnswer: answerEnvelope.ciphertext,
        answerNonce: answerEnvelope.nonce,
        answerTag: answerEnvelope.tag,
        encryptedAnswerKey: answerEnvelope.wrappedKey,
        contentCommitment: commitment.commitment,
        keyId: contentEnvelope.keyId,
        ciphertextSha256: crypto.createHash('sha256').update(contentEnvelope.ciphertext).digest('hex'),
        answerCiphertextSha256: crypto.createHash('sha256').update(answerEnvelope.ciphertext).digest('hex'),
      },
    });

    await this.audit.log({
      actorId: authorId,
      action: 'QUESTION_CREATE',
      targetType: 'question',
      targetId: question.id,
      metadata: { humanId, type: metadata.type, subjectId: metadata.subjectId },
    });

    return {
      id: question.id,
      humanId,
      currentVersion: 1,
      status: 'DRAFT',
    };
  }

  /**
   * Update a question — creates a new version if current is SUBMITTED
   */
  async update(
    questionId: string,
    input: CreateQuestionInput,
    userId: string,
  ) {
    const question = await this.prisma.question.findUniqueOrThrow({
      where: { id: questionId },
      include: {
        versions: { orderBy: { versionNo: 'desc' }, take: 1 },
      },
    });

    // Check workflow lock
    if (question.isLocked) {
      throw new ForbiddenException(
        `Question workflow is currently locked/suspended: ${question.lockReason || 'Administrative freeze'}`,
      );
    }

    // Only author can edit
    if (question.authorId !== userId) {
      await this.audit.log({
        actorId: userId,
        action: 'ACCESS_DENIED',
        targetType: 'question',
        targetId: questionId,
        metadata: { reason: 'not_author' },
      });
      throw new ForbiddenException('You can only edit your own questions');
    }

    const currentVersion = question.versions[0];
    if (!currentVersion) {
      throw new NotFoundException('No version found');
    }

    // Non-draft question versions are strictly immutable (enforced by DB trigger).
    // Any status other than DRAFT must spawn a new version.
    const isSubmitted = currentVersion.status !== 'DRAFT';
    const newVersionNo = isSubmitted ? currentVersion.versionNo + 1 : currentVersion.versionNo;

    const { content, answerKey, metadata } = input;

    // Enforce author subject category specialization on edit
    const authorExpertise = await this.prisma.userSubjectExpertise.findMany({
      where: { userId },
      include: { subject: true },
    });
    if (authorExpertise.length > 0) {
      const allowedSubjectIds = authorExpertise.map((e) => e.subjectId);
      if (!allowedSubjectIds.includes(metadata.subjectId)) {
        const allowedSubjectNames = authorExpertise.map((e) => e.subject.name).join(', ');
        throw new ForbiddenException(
          `Subject category restriction: You are registered as an examiner for ${allowedSubjectNames} only. You cannot change this question to another subject.`,
        );
      }
    }

    const sanitizedContent = this.sanitizeContent(content);

    // Compute commitment
    const canonicalContent = JSON.stringify(sanitizedContent);
    const commitment = this.crypto.computeCommitment(canonicalContent);
    const contentWithSalt = { ...sanitizedContent, _commitmentSalt: commitment.salt };

    const associatedData = `${questionId}:${newVersionNo}`;

    // Encrypt
    const contentEnvelope = await this.crypto.encrypt(
      JSON.stringify(contentWithSalt),
      associatedData,
    );
    const answerEnvelope = await this.crypto.encrypt(
      JSON.stringify(answerKey),
      associatedData,
    );

    if (isSubmitted) {
      // Create new version
      await this.prisma.questionVersion.create({
        data: {
          questionId,
          versionNo: newVersionNo,
          status: 'DRAFT',
          authorId: userId,
          parentVersionId: currentVersion.id,
          encryptedContent: contentEnvelope.ciphertext,
          contentNonce: contentEnvelope.nonce,
          contentTag: contentEnvelope.tag,
          encryptedContentKey: contentEnvelope.wrappedKey,
          encryptedAnswer: answerEnvelope.ciphertext,
          answerNonce: answerEnvelope.nonce,
          answerTag: answerEnvelope.tag,
          encryptedAnswerKey: answerEnvelope.wrappedKey,
          contentCommitment: commitment.commitment,
          keyId: contentEnvelope.keyId,
          ciphertextSha256: crypto.createHash('sha256').update(contentEnvelope.ciphertext).digest('hex'),
          answerCiphertextSha256: crypto.createHash('sha256').update(answerEnvelope.ciphertext).digest('hex'),
        },
      });

      // Update question metadata
      await this.prisma.question.update({
        where: { id: questionId },
        data: {
          currentVersion: newVersionNo,
          subjectId: metadata.subjectId,
          topicId: metadata.topicId,
          subtopicId: metadata.subtopicId,
          type: metadata.type as any,
          difficulty: metadata.difficulty,
          cognitiveLevel: metadata.cognitiveLevel as any,
          marks: metadata.marks,
          negativeMarks: metadata.negativeMarks || 0,
          estimatedTime: metadata.estimatedTimeSeconds,
          language: (metadata.language || 'EN') as any,
        },
      });
    } else {
      // Update existing draft version
      await this.prisma.questionVersion.update({
        where: {
          questionId_versionNo: { questionId, versionNo: currentVersion.versionNo },
        },
        data: {
          encryptedContent: contentEnvelope.ciphertext,
          contentNonce: contentEnvelope.nonce,
          contentTag: contentEnvelope.tag,
          encryptedContentKey: contentEnvelope.wrappedKey,
          encryptedAnswer: answerEnvelope.ciphertext,
          answerNonce: answerEnvelope.nonce,
          answerTag: answerEnvelope.tag,
          encryptedAnswerKey: answerEnvelope.wrappedKey,
          contentCommitment: commitment.commitment,
          keyId: contentEnvelope.keyId,
          ciphertextSha256: crypto.createHash('sha256').update(contentEnvelope.ciphertext).digest('hex'),
          answerCiphertextSha256: crypto.createHash('sha256').update(answerEnvelope.ciphertext).digest('hex'),
        },
      });

      // Update question metadata
      await this.prisma.question.update({
        where: { id: questionId },
        data: {
          subjectId: metadata.subjectId,
          topicId: metadata.topicId,
          subtopicId: metadata.subtopicId,
          type: metadata.type as any,
          difficulty: metadata.difficulty,
          cognitiveLevel: metadata.cognitiveLevel as any,
          marks: metadata.marks,
          negativeMarks: metadata.negativeMarks || 0,
          estimatedTime: metadata.estimatedTimeSeconds,
          language: (metadata.language || 'EN') as any,
        },
      });
    }

    await this.audit.log({
      actorId: userId,
      action: 'QUESTION_EDIT',
      targetType: 'question',
      targetId: questionId,
      metadata: { versionNo: newVersionNo, newVersion: isSubmitted },
    });

    return {
      id: questionId,
      humanId: question.humanId,
      currentVersion: newVersionNo,
      status: 'DRAFT',
      newVersionCreated: isSubmitted,
    };
  }

  /**
   * Submit a question (DRAFT -> SUBMITTED -> SCREENING via background job)
   */
  async submit(
    questionId: string,
    userId: string,
    justification?: string,
    pastPaperCitation?: any,
  ) {
    const question = await this.prisma.question.findUniqueOrThrow({
      where: { id: questionId },
      include: {
        subject: { include: { exam: true } },
        versions: { orderBy: { versionNo: 'desc' }, take: 1 },
      },
    });

    if (question.isLocked) {
      throw new ForbiddenException(
        `Question workflow is currently locked/suspended: ${question.lockReason || 'Administrative freeze'}`,
      );
    }

    if (question.authorId !== userId) {
      throw new ForbiddenException('You can only submit your own questions');
    }

    const currentVersion = question.versions[0];
    if (currentVersion.status !== 'DRAFT') {
      throw new BadRequestException('Only DRAFT questions can be submitted');
    }

    // 1. Check active assignment within validity window (Section 3.3)
    const now = new Date();
    const assignment = await this.prisma.examinerAssignment.findFirst({
      where: {
        examinerId: userId,
        subjectId: question.subjectId,
        status: 'ACTIVE',
        validFrom: { lte: now },
        validTo: { gte: now },
      },
    });
    if (!assignment) {
      throw new ForbiddenException(
        'No ACTIVE examiner assignment within validity window for this subject',
      );
    }

    // 2. Check AI calibration gate (Section 7)
    const exam = question.subject?.exam;
    if (!exam || exam.aiIntakeStatus !== 'OPEN') {
      await this.audit.log({
        actorId: userId,
        action: 'SUBMISSION_BLOCKED_GATE',
        targetType: 'question',
        targetId: questionId,
        metadata: { aiIntakeStatus: exam?.aiIntakeStatus || 'UNKNOWN' },
      });
      throw new ConflictException(
        `AI intake gate is ${exam?.aiIntakeStatus || 'NOT_CALIBRATED'}; submissions are blocked until calibrated and OPEN`,
      );
    }

    // 3. Load active policy for cap & anti-abuse limits
    const policy = await this.prisma.approvalPolicy.findFirst({
      where: {
        isActive: true,
        OR: [
          { examId: question.subject.examId, subjectId: question.subjectId },
          { examId: question.subject.examId, subjectId: null },
          { examId: null, subjectId: null },
        ],
      },
      orderBy: { version: 'desc' },
    });

    const attemptLimit = policy?.perLineageAttemptLimit ?? 5;
    const ratePerMin = policy?.submissionRatePerMin ?? 5;
    const ratePerDay = policy?.submissionRatePerDay ?? 50;

    // 4. Per-lineage attempt limit (Section 5.6)
    const lineageLock = await this.prisma.lineageLock.findUnique({
      where: { questionId },
    });
    if (lineageLock?.isLocked || (lineageLock?.attemptCount ?? 0) >= attemptLimit) {
      await this.prisma.lineageLock.upsert({
        where: { questionId },
        create: {
          questionId,
          attemptCount: lineageLock?.attemptCount ?? attemptLimit,
          isLocked: true,
          lockedAt: now,
          lockReason: 'ATTEMPT_LIMIT_EXCEEDED',
        },
        update: {
          isLocked: true,
          lockedAt: now,
          lockReason: 'ATTEMPT_LIMIT_EXCEEDED',
        },
      });
      await this.audit.log({
        actorId: userId,
        action: 'ATTEMPT_LIMIT_HIT',
        targetType: 'question',
        targetId: questionId,
        metadata: { attemptLimit },
      });
      throw new ForbiddenException(
        `Lineage attempt limit (${attemptLimit}) reached; please write a different question`,
      );
    }

    // 5. Per-examiner submission rate limits (per minute & per day)
    const oneMinAgo = new Date(now.getTime() - 60_000);
    const oneDayAgo = new Date(now.getTime() - 86400_000);
    const [minCount, dayCount] = await Promise.all([
      this.prisma.auditEvent.count({
        where: { actorId: userId, action: 'QUESTION_SUBMITTED', timestamp: { gte: oneMinAgo } },
      }),
      this.prisma.auditEvent.count({
        where: { actorId: userId, action: 'QUESTION_SUBMITTED', timestamp: { gte: oneDayAgo } },
      }),
    ]);
    if (minCount >= ratePerMin || dayCount >= ratePerDay) {
      await this.audit.log({
        actorId: userId,
        action: 'RATE_LIMIT_HIT',
        targetType: 'examiner',
        targetId: userId,
        metadata: { minCount, ratePerMin, dayCount, ratePerDay },
      });
      throw new HttpException('Submission rate limit exceeded', HttpStatus.TOO_MANY_REQUESTS);
    }

    // If justification is provided for a past-paper match, store it encrypted
    if (justification) {
      const encJust = await this.crypto.encrypt(
        JSON.stringify({ justification }),
        `justification:${currentVersion.id}`,
      );
      await this.prisma.examinerJustification.upsert({
        where: { questionVersionId: currentVersion.id },
        create: {
          questionVersionId: currentVersion.id,
          examinerId: userId,
          encryptedJustification: encJust.ciphertext,
          justificationNonce: encJust.nonce,
          justificationTag: encJust.tag,
          encryptedJustKey: encJust.wrappedKey,
          keyId: encJust.keyId,
          pastPaperCitation: pastPaperCitation || null,
        },
        update: {
          encryptedJustification: encJust.ciphertext,
          justificationNonce: encJust.nonce,
          justificationTag: encJust.tag,
          encryptedJustKey: encJust.wrappedKey,
          keyId: encJust.keyId,
          pastPaperCitation: pastPaperCitation || null,
        },
      });
    }

    // 6. Atomic cap check & state transition in ONE transaction locking the assignment row (Section 4a)
    const capPercent = policy?.examinerShareCapPercent ?? 10;
    const multiplier = policy?.bankMultiplier ?? 10;
    const paperCount = policy?.paperQuestionCount ?? 45;

    await this.prisma.$transaction(async (tx) => {
      // Lock the examiner's assignment row
      await tx.$queryRaw`SELECT id FROM examiner_assignments WHERE id = ${assignment.id}::uuid FOR UPDATE`;

      const activeStatuses = ['SUBMITTED', 'SCREENING', 'AI_REVIEW', 'APPROVED'] as const;
      const [examinerRows, subjectRows] = await Promise.all([
        tx.questionVersion.findMany({
          where: {
            authorId: userId,
            supersededAt: null,
            retiredById: null,
            status: { in: [...activeStatuses] },
            question: { subjectId: question.subjectId },
          },
          select: { questionId: true },
        }),
        tx.questionVersion.findMany({
          where: {
            supersededAt: null,
            retiredById: null,
            status: { in: [...activeStatuses] },
            question: { subjectId: question.subjectId },
          },
          select: { questionId: true },
        }),
      ]);

      const examinerActiveLineages = new Set(examinerRows.map((r) => r.questionId)).size;
      const subjectActiveLineages = new Set(subjectRows.map((r) => r.questionId)).size;

      const capMetrics = computeCapMetrics({
        examinerShareCapPercent: capPercent,
        bankMultiplier: multiplier,
        paperQuestionCount: paperCount,
        activeLineagesCount: subjectActiveLineages,
      });

      if (examinerActiveLineages >= capMetrics.maxPerExaminer) {
        await this.audit.log({
          actorId: userId,
          action: 'SUBMISSION_BLOCKED_CAP',
          targetType: 'question',
          targetId: questionId,
          metadata: {
            examinerActiveLineages,
            maxPerExaminer: capMetrics.maxPerExaminer,
            subjectId: question.subjectId,
          },
        });
        throw new BadRequestException(
          `Examiner share cap reached: ${examinerActiveLineages}/${capMetrics.maxPerExaminer} active lineages in this subject`,
        );
      }

      await tx.lineageLock.upsert({
        where: { questionId },
        create: { questionId, attemptCount: 1, isLocked: false },
        update: { attemptCount: { increment: 1 } },
      });

      await tx.questionVersion.update({
        where: { id: currentVersion.id },
        data: { status: 'SUBMITTED' },
      });
    });

    await this.audit.log({
      actorId: userId,
      action: 'QUESTION_SUBMITTED',
      targetType: 'question',
      targetId: questionId,
      metadata: { versionNo: currentVersion.versionNo, subjectId: question.subjectId },
    });

    // Automatically trigger originality screening job
    await this.screeningQueue.enqueue(currentVersion.id);

    return { id: questionId, status: 'SUBMITTED' };
  }

  /**
   * Retire an APPROVED version (author request, only if not in a SEALED/RELEASING/RELEASED paper).
   */
  async retireApprovedVersion(questionId: string, versionNo: number, userId: string) {
    const question = await this.prisma.question.findUniqueOrThrow({
      where: { id: questionId },
      include: {
        subject: true,
        versions: { where: { versionNo } },
      },
    });
    if (question.authorId !== userId) {
      throw new ForbiddenException('You can only retire your own questions');
    }
    const version = question.versions[0];
    if (!version || version.status !== 'APPROVED') {
      throw new BadRequestException('Only APPROVED versions can be retired');
    }

    const activePapers = await this.prisma.paper.count({
      where: {
        examId: question.subject.examId,
        status: { in: ['SEALED', 'RELEASING', 'RELEASED'] },
      },
    });
    if (activePapers > 0) {
      throw new ForbiddenException(
        'Cannot retire an approved version while a SEALED, RELEASING, or RELEASED paper exists for this exam',
      );
    }

    await this.prisma.questionVersion.update({
      where: { id: version.id },
      data: {
        status: 'RETIRED',
        retiredById: userId,
        retirementReason: 'AUTHOR_RETIRED',
      },
    });
    return { questionId, versionNo, status: 'RETIRED' };
  }

  /**
   * Withdraw a question (SUBMITTED/READY_FOR_REVIEW -> WITHDRAWN before reviews start)
   */
  async withdraw(questionId: string, userId: string) {
    const question = await this.prisma.question.findUniqueOrThrow({
      where: { id: questionId },
      include: {
        versions: { orderBy: { versionNo: 'desc' }, take: 1 },
      },
    });

    if (question.isLocked) {
      throw new ForbiddenException(
        `Question workflow is currently locked/suspended: ${question.lockReason || 'Administrative freeze'}`,
      );
    }

    if (question.authorId !== userId) {
      throw new ForbiddenException('You can only withdraw your own questions');
    }

    const currentVersion = question.versions[0];
    if (!['SUBMITTED', 'READY_FOR_REVIEW'].includes(currentVersion.status)) {
      throw new BadRequestException(
        'Only SUBMITTED or READY_FOR_REVIEW questions can be withdrawn before reviewer assignment',
      );
    }

    await this.prisma.questionVersion.update({
      where: { id: currentVersion.id },
      data: { status: 'WITHDRAWN' },
    });

    await this.audit.log({
      actorId: userId,
      action: 'QUESTION_WITHDRAW',
      targetType: 'question',
      targetId: questionId,
      metadata: { versionNo: currentVersion.versionNo },
    });

    return { id: questionId, status: 'WITHDRAWN' };
  }

  /**
   * Get question content (decrypted) — enforces strict role-based access & blind solve barrier
   * ADMIN and AUDITOR MUST NOT access content
   */
  async getContent(
    questionId: string,
    userId: string,
    userRole: string,
    versionNo?: number,
  ) {
    // ADMIN and AUDITOR must never read question content
    if (['ADMIN', 'AUDITOR'].includes(userRole)) {
      await this.audit.log({
        actorId: userId,
        action: 'ACCESS_DENIED',
        targetType: 'question',
        targetId: questionId,
        metadata: { reason: 'role_restriction', role: userRole },
      });
      throw new ForbiddenException('Your role does not permit access to question content');
    }

    const question = await this.prisma.question.findUniqueOrThrow({
      where: { id: questionId },
    });

    // EXAMINER can only read own questions
    if (userRole === 'EXAMINER' && question.authorId !== userId) {
      await this.audit.log({
        actorId: userId,
        action: 'ACCESS_DENIED',
        targetType: 'question',
        targetId: questionId,
        metadata: { reason: 'not_author' },
      });
      throw new ForbiddenException('You can only view your own questions');
    }

    const targetVersion = versionNo || question.currentVersion;
    const version = await this.prisma.questionVersion.findUnique({
      where: {
        questionId_versionNo: { questionId, versionNo: targetVersion },
      },
    });

    if (!version) {
      throw new NotFoundException(`Version ${targetVersion} not found`);
    }

    const associatedData = `${questionId}:${targetVersion}`;

    // Decrypt content
    const contentJson = await this.crypto.decrypt(
      {
        ciphertext: version.encryptedContent,
        nonce: version.contentNonce,
        tag: version.contentTag,
        wrappedKey: version.encryptedContentKey,
        keyId: version.keyId,
      },
      associatedData,
    );

    const content = JSON.parse(contentJson);
    delete content._commitmentSalt;

    // Decrypt answer key
    const answerJson = await this.crypto.decrypt(
      {
        ciphertext: version.encryptedAnswer,
        nonce: version.answerNonce,
        tag: version.answerTag,
        wrappedKey: version.encryptedAnswerKey,
        keyId: version.keyId,
      },
      associatedData,
    );
    const answerKey = JSON.parse(answerJson);

    // Log content access
    await this.audit.log({
      actorId: userId,
      action: 'QUESTION_CONTENT_READ',
      targetType: 'question',
      targetId: questionId,
      metadata: { versionNo: targetVersion },
    });

    return {
      id: question.id,
      humanId: question.humanId,
      versionNo: targetVersion,
      status: version.status,
      content,
      answerKey,
      contentCommitment: version.contentCommitment,
      metadata: {
        subjectId: question.subjectId,
        topicId: question.topicId,
        subtopicId: question.subtopicId,
        type: question.type,
        difficulty: question.difficulty,
        cognitiveLevel: question.cognitiveLevel,
        marks: question.marks,
        negativeMarks: question.negativeMarks,
        estimatedTimeSeconds: question.estimatedTime,
        language: question.language,
      },
    };
  }

  /**
   * Get anonymized reviewer and moderator feedback for the author
   * Anonymity guarantee: Reviewer names/IDs are NEVER leaked (Reviewer A, Reviewer B, Moderator)
   */
  async getAuthorFeedback(questionId: string, userId: string) {
    const question = await this.prisma.question.findUniqueOrThrow({
      where: { id: questionId },
      include: {
        versions: {
          orderBy: { versionNo: 'desc' },
          include: {
            approvals: true,
          },
        },
      },
    });

    if (question.authorId !== userId) {
      throw new ForbiddenException('You can only view feedback for your own questions');
    }

    const feedbackList: any[] = [];

    for (const v of question.versions) {
      for (const app of v.approvals) {
        if (app.role === 'MODERATOR' || app.approvalPath === 'LEGACY_HUMAN') {
          feedbackList.push({
            versionNo: v.versionNo,
            role: app.role,
            decision: app.decision,
            checklist: null,
            comments: `Legacy decision: ${app.decision}`,
            submittedAt: app.timestamp,
          });
        }
      }
    }

    return feedbackList;
  }

  /**
   * Create a new version for an APPROVED, CHANGES_REQUESTED, or REJECTED question
   * Enforces mandatory change justification (min 15 characters) and full review pipeline
   */
  async createNewVersion(input: CreateNewVersionInput, userId: string) {
    const parentVersion = await this.prisma.questionVersion.findUniqueOrThrow({
      where: { id: input.parentVersionId },
      include: { question: true },
    });

    if (parentVersion.authorId !== userId) {
      throw new ForbiddenException('You can only create revisions of your own questions');
    }

    if (!['CHANGES_REQUESTED', 'APPROVED', 'REJECTED'].includes(parentVersion.status)) {
      throw new BadRequestException(
        'Revisions can only be created from questions with status CHANGES_REQUESTED, APPROVED, or REJECTED',
      );
    }

    if (!input.changeJustification || input.changeJustification.trim().length < 15) {
      throw new BadRequestException(
        'A comprehensive change justification of at least 15 characters is required for revisions.',
      );
    }

    const { content, answerKey, metadata } = input;
    const sanitizedContent = this.sanitizeContent(content);

    const newVersionNo = parentVersion.question.currentVersion + 1;
    const associatedData = `${parentVersion.questionId}:${newVersionNo}`;

    // Compute commitment
    const canonicalContent = JSON.stringify(sanitizedContent);
    const { commitment, salt } = this.crypto.computeCommitment(canonicalContent);
    sanitizedContent._commitmentSalt = salt;

    // Encrypt content
    const encryptedContent = await this.crypto.encrypt(
      JSON.stringify(sanitizedContent),
      associatedData,
    );

    // Encrypt answer
    const encryptedAnswer = await this.crypto.encrypt(
      JSON.stringify(answerKey),
      associatedData,
    );

    const newVersion = await this.prisma.$transaction(async (tx) => {
      await tx.question.update({
        where: { id: parentVersion.questionId },
        data: {
          currentVersion: newVersionNo,
          difficulty: metadata.difficulty,
          cognitiveLevel: metadata.cognitiveLevel as any,
          marks: metadata.marks,
          negativeMarks: metadata.negativeMarks ?? 0,
          estimatedTime: metadata.estimatedTimeSeconds,
          language: (metadata.language as any) || 'EN',
        },
      });

      return tx.questionVersion.create({
        data: {
          questionId: parentVersion.questionId,
          versionNo: newVersionNo,
          status: 'DRAFT', // Starts in DRAFT, follows full pipeline
          authorId: userId,
          parentVersionId: parentVersion.id,
          changeJustification: input.changeJustification,
          encryptedContent: encryptedContent.ciphertext,
          contentNonce: encryptedContent.nonce,
          contentTag: encryptedContent.tag,
          encryptedContentKey: encryptedContent.wrappedKey,
          encryptedAnswer: encryptedAnswer.ciphertext,
          answerNonce: encryptedAnswer.nonce,
          answerTag: encryptedAnswer.tag,
          encryptedAnswerKey: encryptedAnswer.wrappedKey,
          contentCommitment: commitment,
          keyId: encryptedContent.keyId,
          ciphertextSha256: crypto.createHash('sha256').update(encryptedContent.ciphertext).digest('hex'),
          answerCiphertextSha256: crypto.createHash('sha256').update(encryptedAnswer.ciphertext).digest('hex'),
        },
      });
    });

    await this.audit.log({
      actorId: userId,
      action: 'NEW_VERSION_CREATE',
      targetType: 'question_version',
      targetId: newVersion.id,
      metadata: {
        questionId: parentVersion.questionId,
        parentVersionId: parentVersion.id,
        versionNo: newVersionNo,
        justificationLength: input.changeJustification.length,
      },
    });

    return {
      id: parentVersion.questionId,
      humanId: parentVersion.question.humanId,
      versionNo: newVersionNo,
      status: 'DRAFT',
      parentVersionId: parentVersion.id,
    };
  }

  /**
   * List questions (metadata only — no content)
   */
  async findAll(
    userId: string,
    userRole: string,
    filters: {
      subjectId?: string;
      status?: string;
      type?: string;
      page?: number;
      limit?: number;
    },
  ) {
    const where: any = {};

    // EXAMINER sees only own questions
    if (userRole === 'EXAMINER') {
      where.authorId = userId;
    }
    // REVIEWER sees only SUBMITTED questions not authored by them
    if (userRole === 'REVIEWER') {
      where.authorId = { not: userId };
      where.versions = { some: { status: 'SUBMITTED' } };
    }
    // MODERATOR sees only questions that reach their queue (DUPLICATE_FLAGGED, MODERATION, or unresolved disagreements)
    if (userRole === 'MODERATOR') {
      where.authorId = { not: userId }; // Cannot see own authored questions
      where.versions = {
        some: {
          OR: [
            { status: 'DUPLICATE_FLAGGED' },
            { status: 'MODERATION' },
            {
              reviews: {
                some: {
                  disagreementFlag: true,
                  disagreementResolved: false,
                },
              },
            },
            {
              difficultyConflictFlag: true,
              difficultyConflictResolved: false,
            },
          ],
        },
      };
    }

    if (filters.subjectId) where.subjectId = filters.subjectId;
    if (filters.type) where.type = filters.type;

    // Status filter through versions
    if (filters.status) {
      where.versions = {
        ...where.versions,
        some: { ...(where.versions?.some || {}), status: filters.status },
      };
    }

    const page = filters.page || 1;
    const limit = filters.limit || 20;
    const skip = (page - 1) * limit;

    const [items, total] = await Promise.all([
      this.prisma.question.findMany({
        where,
        include: {
          subject: { select: { name: true, code: true } },
          topic: { select: { name: true } },
          subtopic: { select: { name: true } },
          author: { select: { name: true } },
          versions: {
            orderBy: { versionNo: 'desc' },
            take: 1,
            select: { versionNo: true, status: true, createdAt: true },
          },
        },
        skip,
        take: limit,
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.question.count({ where }),
    ]);

    return {
      items: items.map((q) => ({
        id: q.id,
        humanId: q.humanId,
        authorId: q.authorId,
        authorName: userRole === 'MODERATOR' ? 'Author' : q.author.name,
        subjectName: q.subject.name,
        subjectCode: q.subject.code,
        topicName: q.topic?.name,
        subtopicName: q.subtopic?.name,
        type: q.type,
        difficulty: q.difficulty,
        cognitiveLevel: q.cognitiveLevel,
        marks: q.marks,
        negativeMarks: q.negativeMarks,
        language: q.language,
        isLocked: q.isLocked,
        lockReason: q.lockReason,
        lockedAt: q.lockedAt ? q.lockedAt.toISOString() : null,
        currentVersion: q.versions[0]?.versionNo || 1,
        status: q.versions[0]?.status || 'DRAFT',
        createdAt: q.createdAt.toISOString(),
        updatedAt: q.updatedAt.toISOString(),
        metadata: {
          subjectId: q.subjectId,
          topicId: q.topicId,
          subtopicId: q.subtopicId,
          type: q.type,
          difficulty: q.difficulty,
          cognitiveLevel: q.cognitiveLevel,
          marks: q.marks,
          negativeMarks: q.negativeMarks,
          estimatedTimeSeconds: q.estimatedTime,
          language: q.language,
        },
      })),
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Get version history for a question
   */
  async getVersionHistory(questionId: string, userId: string, userRole: string) {
    const question = await this.prisma.question.findUniqueOrThrow({
      where: { id: questionId },
    });

    if (userRole === 'EXAMINER' && question.authorId !== userId) {
      throw new ForbiddenException('You can only view your own questions');
    }

    const versions = await this.prisma.questionVersion.findMany({
      where: { questionId },
      select: {
        id: true,
        versionNo: true,
        status: true,
        authorId: true,
        author: {
          select: { id: true, name: true, email: true },
        },
        changeJustification: true,
        contentCommitment: true,
        createdAt: true,
      },
      orderBy: { versionNo: 'desc' },
    });

    return {
      questionId,
      humanId: question.humanId,
      versions,
    };
  }

  /**
   * Sanitize markdown content — strip raw HTML
   */
  private sanitizeContent(content: QuestionContent): QuestionContent {
    return {
      ...content,
      stem: sanitizeHtml(content.stem, {
        allowedTags: [], // Strip all HTML
        allowedAttributes: {},
      }),
      options: content.options?.map((opt) => ({
        ...opt,
        text: sanitizeHtml(opt.text, { allowedTags: [], allowedAttributes: {} }),
      })),
      solution: content.solution
        ? sanitizeHtml(content.solution, { allowedTags: [], allowedAttributes: {} })
        : undefined,
    };
  }

  /**
   * Lock or unlock question workflow (Admin only)
   */
  async toggleLock(
    questionId: string,
    isLocked: boolean,
    reason: string | undefined,
    adminId: string,
  ) {
    const question = await this.prisma.question.findUniqueOrThrow({
      where: { id: questionId },
      include: {
        versions: { orderBy: { versionNo: 'desc' }, take: 1 },
      },
    });

    const updated = await this.prisma.question.update({
      where: { id: questionId },
      data: {
        isLocked,
        lockReason: isLocked ? (reason || 'Administrative governance suspension') : null,
        lockedAt: isLocked ? new Date() : null,
        lockedById: isLocked ? adminId : null,
      },
    });

    await this.audit.log({
      actorId: adminId,
      action: isLocked ? 'QUESTION_WORKFLOW_LOCKED' : 'QUESTION_WORKFLOW_UNLOCKED',
      targetType: 'question',
      targetId: questionId,
      metadata: {
        humanId: question.humanId,
        reason: reason || (isLocked ? 'Administrative lock' : 'Administrative unlock'),
        versionNo: question.versions[0]?.versionNo || 1,
      },
    });

    return {
      id: updated.id,
      humanId: updated.humanId,
      isLocked: updated.isLocked,
      lockReason: updated.lockReason,
      lockedAt: updated.lockedAt,
    };
  }
}
