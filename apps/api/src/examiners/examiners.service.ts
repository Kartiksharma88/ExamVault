import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as Minio from 'minio';
import { z } from 'zod';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { CryptoService } from '../crypto/crypto.service';

export const DEFAULT_MAX_DOCUMENT_BYTES = 5 * 1024 * 1024; // 5 MB

export const ExaminerRegisterSchema = z
  .object({
    fullName: z.string().min(2).max(255),
    email: z.string().email().max(255),
    password: z.string().min(12).max(128),
    phone: z.string().min(6).max(64),
    institution: z.string().min(2).max(255),
    designation: z.string().min(2).max(255),
    highestQualification: z.object({
      degree: z.string().min(1).max(128),
      field: z.string().min(1).max(128),
      institution: z.string().min(1).max(255),
      year: z.number().int().min(1950).max(2100),
    }),
    yearsExperience: z.number().int().min(0).max(80),
    subjectsOfExpertise: z.array(z.string().min(1).max(64)).min(1),
    priorExperience: z.string().max(4000).optional(),
    optionalLinks: z.array(z.string().url().max(512)).max(5).optional(),
    coachingAffiliation: z.boolean(),
    coachingDetails: z.string().max(2000).optional(),
    confidentialityUndertakingAccepted: z.literal(true),
    confidentialityUndertakingVersion: z.string().min(1).max(32),
    dataProcessingConsentAccepted: z.literal(true),
    dataProcessingConsentVersion: z.string().min(1).max(32),
  })
  .refine(
    (d) => !d.coachingAffiliation || (d.coachingDetails && d.coachingDetails.trim().length > 0),
    {
      message: 'coachingDetails is required when coachingAffiliation is true',
      path: ['coachingDetails'],
    },
  );

export type ExaminerRegisterInput = z.infer<typeof ExaminerRegisterSchema>;

export const VerifyExaminerSchema = z.object({
  decision: z.enum(['VERIFY', 'REJECT']),
  reason: z.string().min(3).max(2000),
});

export const ProposeSelectionSchema = z.object({
  examId: z.string().uuid(),
  subjectId: z.string().uuid(),
  examinerId: z.string().uuid(),
  validFrom: z.string().datetime(),
  validTo: z.string().datetime(),
  totpToken: z.string().regex(/^\d{6}$/).optional(),
});

export const ApproveSelectionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  rejectionReason: z.string().max(1000).optional(),
  totpToken: z.string().regex(/^\d{6}$/).optional(),
});

export const UpdateAssignmentStatusSchema = z.object({
  status: z.enum(['ACTIVE', 'SUSPENDED', 'ENDED']),
  reason: z.string().min(3).max(1000).optional(),
});

/**
 * Detect allowed document MIME type strictly from file magic bytes (never extension).
 * Allowed: PDF (%PDF-), JPEG (FF D8 FF), PNG (89 50 4E 47 0D 0A 1A 0A).
 */
export function detectAllowedDocumentType(
  buf: Buffer,
): 'application/pdf' | 'image/jpeg' | 'image/png' | null {
  if (!buf || buf.length < 4) return null;

  // PDF: %PDF-
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  return null;
}

@Injectable()
export class ExaminersService {
  private readonly ipRateMap = new Map<string, number[]>();
  private readonly emailRateMap = new Map<string, number[]>();
  private readonly memoryObjectStore = new Map<string, Buffer>();
  private minioClient: Minio.Client | null = null;
  private readonly docBucket: string;
  private readonly docTokenSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly cryptoSvc: CryptoService,
    private readonly config: ConfigService,
  ) {
    this.docBucket = this.config.get<string>('MINIO_DOC_BUCKET', 'examvault-examiner-docs');
    this.docTokenSecret =
      this.config.get<string>('SESSION_SECRET') || 'dev-doc-token-secret-change-me';

    const endpoint = this.config.get<string>('MINIO_ENDPOINT');
    if (endpoint && process.env.NODE_ENV !== 'test') {
      try {
        this.minioClient = new Minio.Client({
          endPoint: endpoint,
          port: parseInt(this.config.get<string>('MINIO_PORT', '9000'), 10),
          useSSL: this.config.get<string>('MINIO_USE_SSL', 'false') === 'true',
          accessKey: this.config.get<string>('MINIO_ACCESS_KEY', 'examvault_minio'),
          secretKey: this.config.get<string>('MINIO_SECRET_KEY', 'examvault_minio_secret'),
        });
      } catch {
        this.minioClient = null;
      }
    }
  }

  private checkRateLimit(map: Map<string, number[]>, key: string, maxPerWindow: number, windowMs: number) {
    const now = Date.now();
    const hits = (map.get(key) || []).filter((t) => now - t < windowMs);
    if (hits.length >= maxPerWindow) {
      throw new HttpException('Rate limit exceeded. Try again later.', HttpStatus.TOO_MANY_REQUESTS);
    }
    hits.push(now);
    map.set(key, hits);
  }

  private hashIp(ip?: string): string | null {
    if (!ip) return null;
    return crypto.createHash('sha256').update(ip).digest('hex');
  }

  /**
   * Public examiner self-registration.
   * Identical response for new and existing emails to prevent user enumeration.
   */
  async register(
    input: ExaminerRegisterInput,
    ipAddress?: string,
  ): Promise<{ success: boolean; message: string; profileId?: string; uploadToken?: string; _devVerificationToken?: string }> {
    const parsed = ExaminerRegisterSchema.parse(input);
    const normalizedEmail = parsed.email.trim().toLowerCase();

    const ipLimit = parseInt(this.config.get<string>('REG_RATE_LIMIT_IP_PER_HOUR', '5'), 10);
    const emailLimit = parseInt(this.config.get<string>('REG_RATE_LIMIT_EMAIL_PER_HOUR', '3'), 10);
    if (ipAddress) this.checkRateLimit(this.ipRateMap, ipAddress, ipLimit, 3600_000);
    this.checkRateLimit(this.emailRateMap, normalizedEmail, emailLimit, 3600_000);

    const existingUser = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    const genericResponse = {
      success: true,
      message: 'If the email is eligible, a verification link has been sent.',
    };

    if (existingUser) {
      return genericResponse;
    }

    const passwordHash = await this.auth.hashPassword(parsed.password);
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const ipHash = this.hashIp(ipAddress);

    const created = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email: normalizedEmail,
          name: parsed.fullName.trim(),
          passwordHash,
          role: 'EXAMINER',
          mfaEnabled: true,
          mustSetupMfa: false,
          isActive: true,
        },
      });

      const profile = await tx.examinerProfile.create({
        data: {
          userId: user.id,
          fullName: parsed.fullName.trim(),
          email: normalizedEmail,
          phone: parsed.phone.trim(),
          institution: parsed.institution.trim(),
          designation: parsed.designation.trim(),
          highestDegree: parsed.highestQualification.degree.trim(),
          highestField: parsed.highestQualification.field.trim(),
          highestInstitution: parsed.highestQualification.institution.trim(),
          highestYear: parsed.highestQualification.year,
          yearsExperience: parsed.yearsExperience,
          subjectsOfExpertise: parsed.subjectsOfExpertise,
          priorExperience: parsed.priorExperience?.trim() || null,
          optionalLinks: parsed.optionalLinks || [],
          coachingAffiliation: parsed.coachingAffiliation,
          coachingDetails: parsed.coachingAffiliation ? parsed.coachingDetails?.trim() || null : null,
          status: 'EMAIL_UNVERIFIED',
        },
      });

      await tx.consentRecord.create({
        data: {
          examinerProfileId: profile.id,
          consentType: 'CONFIDENTIALITY_UNDERTAKING',
          version: parsed.confidentialityUndertakingVersion,
          ipHash,
        },
      });

      await tx.consentRecord.create({
        data: {
          examinerProfileId: profile.id,
          consentType: 'DATA_PROCESSING_CONSENT',
          version: parsed.dataProcessingConsentVersion,
          ipHash,
        },
      });

      await tx.examinerVerificationToken.create({
        data: {
          examinerProfileId: profile.id,
          tokenHash,
          expiresAt: new Date(Date.now() + 24 * 3600_000),
        },
      });

      return { user, profile };
    });

    await this.audit.log({
      actorId: created.user.id,
      action: 'EXAMINER_REGISTERED',
      targetType: 'examiner_profile',
      targetId: created.profile.id,
      metadata: {
        coachingAffiliation: parsed.coachingAffiliation,
        yearsExperience: parsed.yearsExperience,
      },
    });

    return {
      ...genericResponse,
      profileId: created.profile.id,
      uploadToken: this.createRegistrationUploadToken(created.profile.id),
      ...(process.env.NODE_ENV !== 'production' ? { _devVerificationToken: rawToken } : {}),
    };
  }

  private getUploadSecret(): string {
    return this.config.get<string>('SESSION_SECRET') || this.config.get<string>('MASTER_KEY') || 'examvault-reg-upload-secret';
  }

  private createRegistrationUploadToken(profileId: string): string {
    const exp = Date.now() + 15 * 60_000;
    const payload = `${profileId}.${exp}`;
    const sig = crypto.createHmac('sha256', this.getUploadSecret()).update(payload).digest('hex');
    return `${payload}.${sig}`;
  }

  private verifyRegistrationUploadToken(profileId: string, token: string): boolean {
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 3) return false;
    const [tokProfileId, expStr, sig] = parts;
    if (tokProfileId !== profileId) return false;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || Date.now() > exp) return false;
    const expected = crypto.createHmac('sha256', this.getUploadSecret()).update(`${tokProfileId}.${expStr}`).digest('hex');
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  }

  async uploadDocumentWithRegistrationToken(
    profileId: string,
    docType: 'QUALIFICATION_PROOF' | 'EXPERIENCE_PROOF' | 'IDENTITY_PROOF',
    file: { originalname: string; buffer: Buffer; size: number },
    token: string,
  ) {
    if (!this.verifyRegistrationUploadToken(profileId, token)) {
      throw new ForbiddenException('Invalid or expired registration document upload token');
    }
    const profile = await this.prisma.examinerProfile.findUnique({ where: { id: profileId } });
    if (!profile) throw new NotFoundException('Examiner profile not found');
    return this.uploadDocument(profile.userId, docType, file);
  }

  async verifyEmail(rawToken: string) {
    if (!rawToken || rawToken.length < 16) {
      throw new BadRequestException('Invalid verification token');
    }
    const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
    const tokenRec = await this.prisma.examinerVerificationToken.findUnique({
      where: { tokenHash },
    });

    if (!tokenRec || tokenRec.usedAt || tokenRec.expiresAt < new Date()) {
      throw new BadRequestException('Verification token is invalid or expired');
    }

    const profile = await this.prisma.examinerProfile.findUnique({
      where: { id: tokenRec.examinerProfileId },
    });
    if (!profile) throw new NotFoundException('Examiner profile not found');

    await this.prisma.$transaction(async (tx) => {
      await tx.examinerVerificationToken.update({
        where: { id: tokenRec.id },
        data: { usedAt: new Date() },
      });
      await tx.examinerProfile.update({
        where: { id: profile.id },
        data: {
          status: profile.status === 'EMAIL_UNVERIFIED' ? 'SUBMITTED' : profile.status,
          emailVerifiedAt: new Date(),
        },
      });
    });

    await this.audit.log({
      actorId: profile.userId,
      action: 'EMAIL_VERIFIED',
      targetType: 'examiner_profile',
      targetId: profile.id,
    });

    return { status: 'SUBMITTED' };
  }

  async getMyStatus(userId: string) {
    const now = new Date();
    const [profile, assignments] = await Promise.all([
      this.prisma.examinerProfile.findUnique({
        where: { userId },
        include: { documents: true, consents: true },
      }),
      this.prisma.examinerAssignment.findMany({
        where: {
          examinerId: userId,
          status: 'ACTIVE',
          validFrom: { lte: now },
          validTo: { gte: now },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const subjectIds = [...new Set(assignments.map((a) => a.subjectId))];
    const subjects = subjectIds.length
      ? await this.prisma.subject.findMany({
          where: { id: { in: subjectIds }, isActive: true },
          select: { id: true, code: true, name: true },
        })
      : [];
    const subjectMap = new Map(subjects.map((s) => [s.id, s]));
    const activeAssignments = assignments
      .filter((a) => subjectMap.has(a.subjectId))
      .map((a) => ({
        id: a.id,
        examId: a.examId,
        subjectId: a.subjectId,
        subject: subjectMap.get(a.subjectId)!,
        validFrom: a.validFrom,
        validTo: a.validTo,
      }));

    if (!profile) {
      return {
        registered: false,
        status: null,
        activeAssignments,
        canAuthorQuestions: activeAssignments.length > 0,
      };
    }

    return {
      registered: true,
      profileId: profile.id,
      fullName: profile.fullName,
      institution: profile.institution,
      designation: profile.designation,
      highestDegree: profile.highestDegree,
      highestField: profile.highestField,
      yearsExperience: profile.yearsExperience,
      subjectsOfExpertise: profile.subjectsOfExpertise,
      status: profile.status,
      rejectionReason: profile.rejectionReason,
      quarantined: profile.quarantined,
      emailVerifiedAt: profile.emailVerifiedAt,
      verifiedAt: profile.verifiedAt,
      activeAssignments,
      canAuthorQuestions:
        profile.status === 'VERIFIED' &&
        !profile.quarantined &&
        activeAssignments.length > 0,
      documents: profile.documents
        .filter((d) => !d.deletedAt)
        .map((d) => ({
          id: d.id,
          docType: d.docType,
          mimeType: d.mimeType,
          sizeBytes: d.sizeBytes,
          createdAt: d.createdAt,
        })),
    };
  }

  async uploadDocument(
    userId: string,
    docType: 'QUALIFICATION_PROOF' | 'EXPERIENCE_PROOF' | 'IDENTITY_PROOF',
    file: { originalname: string; buffer: Buffer; size: number },
  ) {
    if (!['QUALIFICATION_PROOF', 'EXPERIENCE_PROOF', 'IDENTITY_PROOF'].includes(docType)) {
      throw new BadRequestException('Invalid document type');
    }
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('Empty file');
    }

    const maxBytes = parseInt(
      this.config.get<string>('MAX_EXAMINER_DOC_BYTES', String(DEFAULT_MAX_DOCUMENT_BYTES)),
      10,
    );
    if (file.size > maxBytes || file.buffer.length > maxBytes) {
      throw new BadRequestException(`File exceeds maximum size of ${maxBytes} bytes`);
    }

    const detectedMime = detectAllowedDocumentType(file.buffer);
    if (!detectedMime) {
      throw new BadRequestException('Unsupported file content: only PDF, JPEG, or PNG are allowed');
    }

    const profile = await this.prisma.examinerProfile.findUnique({ where: { userId } });
    if (!profile) throw new NotFoundException('Examiner profile not found');

    const sha256 = crypto.createHash('sha256').update(file.buffer).digest('hex');
    const objectKey = `examiners/${profile.id}/${docType.toLowerCase()}-${Date.now()}.enc`;
    const enc = await this.cryptoSvc.encrypt(
      file.buffer.toString('base64'),
      `examiner-doc:${profile.id}:${docType}`,
    );

    await this.storeEncryptedObject(objectKey, enc.ciphertext);

    const doc = await this.prisma.examinerDocument.upsert({
      where: {
        examinerProfileId_docType: { examinerProfileId: profile.id, docType },
      },
      create: {
        examinerProfileId: profile.id,
        docType,
        originalFilename: file.originalname.slice(0, 255),
        mimeType: detectedMime,
        sizeBytes: file.buffer.length,
        sha256,
        objectKey,
        wrappedKey: enc.wrappedKey,
        nonce: enc.nonce,
        tag: enc.tag,
        keyId: enc.keyId,
      },
      update: {
        originalFilename: file.originalname.slice(0, 255),
        mimeType: detectedMime,
        sizeBytes: file.buffer.length,
        sha256,
        objectKey,
        wrappedKey: enc.wrappedKey,
        nonce: enc.nonce,
        tag: enc.tag,
        keyId: enc.keyId,
        deletedAt: null,
        retentionDeleteAfter: null,
      },
    });

    return {
      id: doc.id,
      docType: doc.docType,
      mimeType: doc.mimeType,
      sizeBytes: doc.sizeBytes,
    };
  }

  private async storeEncryptedObject(objectKey: string, data: Buffer) {
    if (this.minioClient) {
      try {
        const exists = await this.minioClient.bucketExists(this.docBucket);
        if (!exists) await this.minioClient.makeBucket(this.docBucket);
        await this.minioClient.putObject(this.docBucket, objectKey, data);
        return;
      } catch {
        // Fallback to in-memory store in dev/test when MinIO is offline
      }
    }
    this.memoryObjectStore.set(objectKey, data);
  }

  private async readEncryptedObject(objectKey: string): Promise<Buffer> {
    if (this.memoryObjectStore.has(objectKey)) {
      return this.memoryObjectStore.get(objectKey)!;
    }
    if (this.minioClient) {
      const stream = await this.minioClient.getObject(this.docBucket, objectKey);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      return Buffer.concat(chunks);
    }
    throw new NotFoundException('Encrypted document object not found');
  }

  private async deleteEncryptedObject(objectKey: string) {
    this.memoryObjectStore.delete(objectKey);
    if (this.minioClient) {
      try {
        await this.minioClient.removeObject(this.docBucket, objectKey);
      } catch {
        // Ignore if already deleted
      }
    }
  }

  async createDocumentAccessToken(docId: string, actorRole: string) {
    if (actorRole !== 'ADMIN') {
      throw new ForbiddenException('Only ADMIN can view examiner documents');
    }
    const doc = await this.prisma.examinerDocument.findUnique({ where: { id: docId } });
    if (!doc || doc.deletedAt) throw new NotFoundException('Document not found');

    const exp = Date.now() + 120_000; // 2-minute short-lived link
    const payload = `${docId}.${exp}`;
    const sig = crypto
      .createHmac('sha256', this.docTokenSecret)
      .update(payload)
      .digest('hex');
    return {
      token: `${payload}.${sig}`,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  async downloadDocumentWithToken(docId: string, token: string, adminId: string) {
    const parts = (token || '').split('.');
    if (parts.length !== 3 || parts[0] !== docId) {
      throw new ForbiddenException('Invalid document access token');
    }
    const exp = Number(parts[1]);
    if (!Number.isFinite(exp) || exp < Date.now()) {
      throw new ForbiddenException('Document access token expired');
    }
    const expectedSig = crypto
      .createHmac('sha256', this.docTokenSecret)
      .update(`${parts[0]}.${parts[1]}`)
      .digest('hex');
    if (!crypto.timingSafeEqual(Buffer.from(parts[2]), Buffer.from(expectedSig))) {
      throw new ForbiddenException('Invalid document access signature');
    }

    const doc = await this.prisma.examinerDocument.findUnique({ where: { id: docId } });
    if (!doc || doc.deletedAt) throw new NotFoundException('Document not found');

    const ciphertext = await this.readEncryptedObject(doc.objectKey);
    const b64 = await this.cryptoSvc.decrypt(
      {
        ciphertext,
        nonce: doc.nonce,
        tag: doc.tag,
        wrappedKey: doc.wrappedKey,
        keyId: doc.keyId,
      },
      `examiner-doc:${doc.examinerProfileId}:${doc.docType}`,
    );

    await this.audit.log({
      actorId: adminId,
      action: 'DOCUMENT_VIEWED',
      targetType: 'examiner_document',
      targetId: doc.id,
      metadata: { examinerProfileId: doc.examinerProfileId, docType: doc.docType },
    });

    return {
      buffer: Buffer.from(b64, 'base64'),
      mimeType: doc.mimeType,
      filename: doc.originalFilename,
    };
  }

  async cleanupRejectedDocuments(actorId = 'system') {
    const now = new Date();
    const expired = await this.prisma.examinerDocument.findMany({
      where: {
        deletedAt: null,
        retentionDeleteAfter: { lte: now },
      },
    });

    for (const doc of expired) {
      await this.deleteEncryptedObject(doc.objectKey);
      await this.prisma.examinerDocument.update({
        where: { id: doc.id },
        data: { deletedAt: now },
      });
      await this.audit.log({
        actorId: actorId === 'system' ? undefined : actorId,
        action: 'DOCUMENTS_DELETED',
        targetType: 'examiner_document',
        targetId: doc.id,
        metadata: { examinerProfileId: doc.examinerProfileId, docType: doc.docType },
      });
    }

    return { deletedCount: expired.length };
  }

  // ── Admin Verification (Section 3.2) ──────────────────────────────

  async listProfiles(filters?: {
    status?: string;
    subject?: string;
    minYearsExperience?: number;
    qualification?: string;
    coachingAffiliation?: boolean;
  }) {
    const profiles = await this.prisma.examinerProfile.findMany({
      where: {
        ...(filters?.status ? { status: filters.status } : {}),
        ...(filters?.minYearsExperience !== undefined
          ? { yearsExperience: { gte: filters.minYearsExperience } }
          : {}),
        ...(filters?.coachingAffiliation !== undefined
          ? { coachingAffiliation: filters.coachingAffiliation }
          : {}),
      },
      include: {
        documents: {
          where: { deletedAt: null },
          select: { id: true, docType: true, mimeType: true, sizeBytes: true, createdAt: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const filtered = profiles.filter((p) => {
      if (filters?.subject) {
        const subs = Array.isArray(p.subjectsOfExpertise) ? (p.subjectsOfExpertise as string[]) : [];
        if (!subs.includes(filters.subject)) return false;
      }
      if (filters?.qualification) {
        const q = filters.qualification.toLowerCase();
        if (
          !p.highestDegree.toLowerCase().includes(q) &&
          !p.highestField.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });

    const userIds = Array.from(new Set(filtered.map((p) => p.userId).filter(Boolean)));
    const countsByUser = new Map<
      string,
      { total: number; bySubject: Array<{ subjectId: string; code: string; name: string; count: number }> }
    >();

    if (userIds.length > 0 && typeof (this.prisma as any).question?.groupBy === 'function') {
      const grouped: Array<{ authorId: string; subjectId: string; _count: { _all: number } }> =
        await (this.prisma as any).question.groupBy({
          by: ['authorId', 'subjectId'],
          where: {
            authorId: { in: userIds },
            subject: { isActive: true },
            versions: {
              some: {
                status: { notIn: ['DRAFT', 'WITHDRAWN'] },
              },
            },
          },
          _count: { _all: true },
        });

      const subjectIds = Array.from(new Set(grouped.map((g) => g.subjectId)));
      const subjects =
        subjectIds.length > 0
          ? await this.prisma.subject.findMany({
              where: { id: { in: subjectIds } },
              select: { id: true, code: true, name: true },
            })
          : [];
      const subjectMap = new Map(subjects.map((s) => [s.id, s]));

      for (const g of grouped) {
        const entry = countsByUser.get(g.authorId) || { total: 0, bySubject: [] };
        const cnt = Number(g._count?._all ?? 0);
        const subj = subjectMap.get(g.subjectId);
        entry.total += cnt;
        entry.bySubject.push({
          subjectId: g.subjectId,
          code: subj?.code || 'SUB',
          name: subj?.name || 'Subject',
          count: cnt,
        });
        countsByUser.set(g.authorId, entry);
      }
    }

    return filtered.map((p) => {
      const stats = countsByUser.get(p.userId) || { total: 0, bySubject: [] };
      return {
        ...p,
        submittedQuestionsTotal: stats.total,
        submittedQuestionsBySubject: stats.bySubject,
      };
    });
  }

  async verifyOrRejectApplicant(
    profileId: string,
    decision: 'VERIFY' | 'REJECT',
    reason: string,
    adminId: string,
  ) {
    if (!reason || reason.trim().length < 3) {
      throw new BadRequestException('A mandatory reason is required');
    }
    const profile = await this.prisma.examinerProfile.findUnique({ where: { id: profileId } });
    if (!profile) throw new NotFoundException('Examiner profile not found');
    if (profile.status !== 'SUBMITTED') {
      throw new BadRequestException(`Applicant must be in SUBMITTED state (current: ${profile.status})`);
    }

    const retentionDays = parseInt(
      this.config.get<string>('REJECTED_DOC_RETENTION_DAYS', '30'),
      10,
    );
    const nextStatus = decision === 'VERIFY' ? 'VERIFIED' : 'REJECTED';

    await this.prisma.$transaction(async (tx) => {
      await tx.examinerProfile.update({
        where: { id: profileId },
        data: {
          status: nextStatus,
          verifiedById: adminId,
          verifiedAt: decision === 'VERIFY' ? new Date() : null,
          rejectionReason: decision === 'REJECT' ? reason.trim() : null,
        },
      });

      if (decision === 'REJECT') {
        const deleteAfter = new Date(Date.now() + retentionDays * 86400_000);
        await tx.examinerDocument.updateMany({
          where: { examinerProfileId: profileId, deletedAt: null },
          data: { retentionDeleteAfter: deleteAfter },
        });
      }
    });

    await this.audit.log({
      actorId: adminId,
      action: decision === 'VERIFY' ? 'EXAMINER_VERIFIED' : 'EXAMINER_REJECTED',
      targetType: 'examiner_profile',
      targetId: profileId,
      metadata: { reason: reason.trim(), coachingAffiliation: profile.coachingAffiliation },
    });

    return { profileId, status: nextStatus };
  }

  // ── Selection & Assignments (Section 3.3) ─────────────────────────

  async proposeSelection(
    input: z.infer<typeof ProposeSelectionSchema>,
    proposerId: string,
  ) {
    const parsed = ProposeSelectionSchema.parse(input);
    const profile = await this.prisma.examinerProfile.findUnique({
      where: { userId: parsed.examinerId },
    });
    if (!profile || profile.status !== 'VERIFIED') {
      throw new BadRequestException('Only VERIFIED examiners can be selected');
    }
    if (profile.quarantined) {
      throw new BadRequestException('Quarantined examiners cannot be selected');
    }

    const specs = Array.isArray(profile.subjectsOfExpertise)
      ? (profile.subjectsOfExpertise as string[]).map((s) => s.toUpperCase())
      : [];
    if (specs.length > 0 && typeof (this.prisma as any).subject?.findUnique === 'function') {
      const targetSubj = await this.prisma.subject.findUnique({
        where: { id: parsed.subjectId },
        select: { code: true, name: true },
      });
      if (targetSubj && !specs.includes(targetSubj.code.toUpperCase()) && !specs.includes(targetSubj.name.toUpperCase())) {
        throw new BadRequestException(
          `Examiner specialization is ${specs.join(', ')} and cannot be assigned to ${targetSubj.name} (${targetSubj.code})`,
        );
      }
    }

    const policy = await this.prisma.approvalPolicy.findFirst({
      where: {
        isActive: true,
        OR: [
          { examId: parsed.examId, subjectId: parsed.subjectId },
          { examId: parsed.examId, subjectId: null },
          { examId: null, subjectId: null },
        ],
      },
      orderBy: { version: 'desc' },
    });

    const requireTwoAdmin = policy?.requireTwoAdminSelection ?? true;
    if (parsed.totpToken) {
      const ok = await this.auth.verifyStepUpTotp(proposerId, parsed.totpToken);
      if (!ok) throw new ForbiddenException('Invalid step-up TOTP token');
    }

    const validFrom = new Date(parsed.validFrom);
    const validTo = new Date(parsed.validTo);
    if (validTo <= validFrom) {
      throw new BadRequestException('validTo must be after validFrom');
    }

    if (!requireTwoAdmin) {
      const assignment = await this.prisma.examinerAssignment.upsert({
        where: {
          examId_subjectId_examinerId: {
            examId: parsed.examId,
            subjectId: parsed.subjectId,
            examinerId: parsed.examinerId,
          },
        },
        create: {
          examId: parsed.examId,
          subjectId: parsed.subjectId,
          examinerId: parsed.examinerId,
          status: 'ACTIVE',
          selectedById: proposerId,
          validFrom,
          validTo,
        },
        update: {
          status: 'ACTIVE',
          selectedById: proposerId,
          validFrom,
          validTo,
        },
      });
      await this.audit.log({
        actorId: proposerId,
        action: 'EXAMINER_SELECTED',
        targetType: 'examiner_assignment',
        targetId: assignment.id,
        metadata: { examId: parsed.examId, subjectId: parsed.subjectId, examinerId: parsed.examinerId },
      });
      return { assignment, twoAdminRequired: false };
    }

    const proposal = await this.prisma.examinerSelectionProposal.create({
      data: {
        examId: parsed.examId,
        subjectId: parsed.subjectId,
        examinerId: parsed.examinerId,
        validFrom,
        validTo,
        proposerId,
        status: 'PENDING',
      },
    });
    return { proposal, twoAdminRequired: true };
  }

  async approveSelectionProposal(
    proposalId: string,
    input: z.infer<typeof ApproveSelectionSchema>,
    approverId: string,
  ) {
    const parsed = ApproveSelectionSchema.parse(input);
    const proposal = await this.prisma.examinerSelectionProposal.findUnique({
      where: { id: proposalId },
    });
    if (!proposal) throw new NotFoundException('Selection proposal not found');
    if (proposal.status !== 'PENDING') {
      throw new BadRequestException(`Proposal is already ${proposal.status}`);
    }
    if (proposal.proposerId === approverId) {
      throw new ForbiddenException('Two-admin rule: approver must be a different ADMIN from proposer');
    }
    if (parsed.totpToken) {
      const ok = await this.auth.verifyStepUpTotp(approverId, parsed.totpToken);
      if (!ok) throw new ForbiddenException('Invalid step-up TOTP token');
    }

    if (parsed.decision === 'REJECT') {
      return this.prisma.examinerSelectionProposal.update({
        where: { id: proposalId },
        data: {
          status: 'REJECTED',
          approverId,
          rejectionReason: parsed.rejectionReason || 'Rejected by second admin',
          approvedAt: new Date(),
        },
      });
    }

    const assignment = await this.prisma.$transaction(async (tx) => {
      await tx.examinerSelectionProposal.update({
        where: { id: proposalId },
        data: {
          status: 'APPROVED',
          approverId,
          approvedAt: new Date(),
        },
      });

      return tx.examinerAssignment.upsert({
        where: {
          examId_subjectId_examinerId: {
            examId: proposal.examId,
            subjectId: proposal.subjectId,
            examinerId: proposal.examinerId,
          },
        },
        create: {
          examId: proposal.examId,
          subjectId: proposal.subjectId,
          examinerId: proposal.examinerId,
          status: 'ACTIVE',
          selectedById: proposal.proposerId,
          approvedById: approverId,
          validFrom: proposal.validFrom,
          validTo: proposal.validTo,
        },
        update: {
          status: 'ACTIVE',
          selectedById: proposal.proposerId,
          approvedById: approverId,
          validFrom: proposal.validFrom,
          validTo: proposal.validTo,
        },
      });
    });

    await this.audit.log({
      actorId: approverId,
      action: 'EXAMINER_SELECTED',
      targetType: 'examiner_assignment',
      targetId: assignment.id,
      metadata: {
        examId: assignment.examId,
        subjectId: assignment.subjectId,
        examinerId: assignment.examinerId,
        proposerId: proposal.proposerId,
      },
    });

    return { assignment };
  }

  async updateAssignmentStatus(
    assignmentId: string,
    status: 'ACTIVE' | 'SUSPENDED' | 'ENDED',
    adminId: string,
    reason?: string,
  ) {
    const existing = await this.prisma.examinerAssignment.findUnique({ where: { id: assignmentId } });
    if (!existing) throw new NotFoundException('Assignment not found');

    const updated = await this.prisma.examinerAssignment.update({
      where: { id: assignmentId },
      data: { status },
    });

    const action =
      status === 'SUSPENDED'
        ? 'EXAMINER_SUSPENDED'
        : status === 'ENDED'
        ? 'EXAMINER_ENDED'
        : 'EXAMINER_SELECTED';

    await this.audit.log({
      actorId: adminId,
      action,
      targetType: 'examiner_assignment',
      targetId: assignmentId,
      metadata: { status, reason },
    });

    return updated;
  }

  async listAssignments(filters?: { examId?: string; subjectId?: string; examinerId?: string }) {
    return this.prisma.examinerAssignment.findMany({
      where: {
        ...(filters?.examId ? { examId: filters.examId } : {}),
        ...(filters?.subjectId ? { subjectId: filters.subjectId } : {}),
        ...(filters?.examinerId ? { examinerId: filters.examinerId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listSelectionProposals(examId?: string) {
    return this.prisma.examinerSelectionProposal.findMany({
      where: examId ? { examId } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Assert that an examiner has an ACTIVE assignment for the subject within its validity window.
   */
  async assertActiveAssignment(examinerId: string, subjectId: string, now = new Date()) {
    const assignment = await this.prisma.examinerAssignment.findFirst({
      where: {
        examinerId,
        subjectId,
        status: 'ACTIVE',
        validFrom: { lte: now },
        validTo: { gte: now },
      },
    });
    if (!assignment) {
      throw new ForbiddenException(
        'Examiner does not have an ACTIVE assignment within its validity window for this subject',
      );
    }
    return assignment;
  }

  // ── Quarantine (Section 9, Two-Admin Default) ─────────────────────

  async proposeQuarantine(
    examinerId: string,
    action: 'QUARANTINE' | 'UNQUARANTINE',
    reason: string,
    proposerId: string,
  ) {
    if (!reason || reason.trim().length < 3) {
      throw new BadRequestException('A mandatory reason is required');
    }
    const profile = await this.prisma.examinerProfile.findUnique({
      where: { userId: examinerId },
    });
    if (!profile) throw new NotFoundException('Examiner profile not found');

    const sealedPaperCount = await this.prisma.paper.count({
      where: { status: 'SEALED' },
    });

    return this.prisma.quarantineRecord.create({
      data: {
        examinerId,
        action,
        reason: reason.trim(),
        proposedById: proposerId,
        status: 'PENDING',
        sealedPaperCount,
      },
    });
  }

  async approveQuarantine(
    recordId: string,
    decision: 'APPROVE' | 'REJECT',
    approverId: string,
  ) {
    const rec = await this.prisma.quarantineRecord.findUnique({ where: { id: recordId } });
    if (!rec) throw new NotFoundException('Quarantine record not found');
    if (rec.status !== 'PENDING') {
      throw new BadRequestException(`Quarantine record is already ${rec.status}`);
    }
    if (rec.proposedById === approverId) {
      throw new ForbiddenException(
        'Two-admin rule: a different ADMIN must approve quarantine actions',
      );
    }

    if (decision === 'REJECT') {
      return this.prisma.quarantineRecord.update({
        where: { id: recordId },
        data: { status: 'REJECTED', approvedById: approverId, appliedAt: new Date() },
      });
    }

    const quarantined = rec.action === 'QUARANTINE';
    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.examinerProfile.update({
        where: { userId: rec.examinerId },
        data: {
          quarantined,
          quarantinedAt: quarantined ? now : null,
          quarantinedReason: quarantined ? rec.reason : null,
        },
      });
      return tx.quarantineRecord.update({
        where: { id: recordId },
        data: { status: 'APPLIED', approvedById: approverId, appliedAt: now },
      });
    });

    await this.audit.log({
      actorId: approverId,
      action: quarantined ? 'QUARANTINE_APPLIED' : 'QUARANTINE_REVERSED',
      targetType: 'examiner_profile',
      targetId: rec.examinerId,
      metadata: {
        reason: rec.reason,
        sealedPaperCount: rec.sealedPaperCount,
        proposerId: rec.proposedById,
      },
    });

    return updated;
  }

  async listQuarantineRecords(examinerId?: string) {
    return this.prisma.quarantineRecord.findMany({
      where: examinerId ? { examinerId } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }
}
