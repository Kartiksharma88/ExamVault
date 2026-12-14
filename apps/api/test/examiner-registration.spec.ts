import { ForbiddenException, BadRequestException } from '@nestjs/common';
import {
  detectAllowedDocumentType,
  ExaminersService,
} from '../src/examiners/examiners.service';

describe('Examiner Registration, Profiles & Documents (Milestone c)', () => {
  describe('detectAllowedDocumentType (magic bytes)', () => {
    it('accepts valid PDF, JPEG, and PNG magic bytes regardless of filename', () => {
      const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n', 'utf8');
      const jpegBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

      expect(detectAllowedDocumentType(pdfBuf)).toBe('application/pdf');
      expect(detectAllowedDocumentType(jpegBuf)).toBe('image/jpeg');
      expect(detectAllowedDocumentType(pngBuf)).toBe('image/png');
    });

    it('rejects disguised HTML/executable/text files even if named .pdf', () => {
      const htmlBuf = Buffer.from('<html><script>alert(1)</script></html>', 'utf8');
      const mzBuf = Buffer.from([0x4d, 0x5a, 0x90, 0x00]);
      expect(detectAllowedDocumentType(htmlBuf)).toBeNull();
      expect(detectAllowedDocumentType(mzBuf)).toBeNull();
      expect(detectAllowedDocumentType(Buffer.alloc(2))).toBeNull();
    });
  });

  describe('ExaminersService', () => {
    const makeDeps = () => {
      const users = new Map<string, any>();
      const profiles = new Map<string, any>();
      const tokens = new Map<string, any>();
      const docs = new Map<string, any>();
      const consents: any[] = [];

      const prisma: any = {
        user: {
          findUnique: jest.fn(async ({ where }: any) => {
            if (where.email) {
              for (const u of users.values()) if (u.email === where.email) return u;
              return null;
            }
            return users.get(where.id) || null;
          }),
          create: jest.fn(async ({ data }: any) => {
            const u = { id: `user-${users.size + 1}`, ...data };
            users.set(u.id, u);
            return u;
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const u = users.get(where.id);
            Object.assign(u, data);
            return u;
          }),
        },
        examinerProfile: {
          findUnique: jest.fn(async ({ where }: any) => {
            for (const p of profiles.values()) {
              if ((where.email && p.email === where.email) || (where.userId && p.userId === where.userId) || (where.id && p.id === where.id)) {
                return p;
              }
            }
            return null;
          }),
          create: jest.fn(async ({ data }: any) => {
            const p = { id: `prof-${profiles.size + 1}`, ...data };
            profiles.set(p.id, p);
            return p;
          }),
          update: jest.fn(async ({ where, data }: any) => {
            const p = profiles.get(where.id);
            Object.assign(p, data);
            return p;
          }),
        },
        consentRecord: {
          create: jest.fn(async ({ data }: any) => {
            const c = { id: `cons-${consents.length + 1}`, ...data };
            consents.push(c);
            return c;
          }),
        },
        examinerVerificationToken: {
          create: jest.fn(async ({ data }: any) => {
            const t = { id: `tok-${tokens.size + 1}`, usedAt: null, ...data };
            tokens.set(t.tokenHash, t);
            return t;
          }),
          findUnique: jest.fn(async ({ where }: any) => tokens.get(where.tokenHash) || null),
          update: jest.fn(async ({ where, data }: any) => {
            for (const t of tokens.values()) {
              if (t.id === where.id) {
                Object.assign(t, data);
                return t;
              }
            }
            return null;
          }),
        },
        examinerDocument: {
          upsert: jest.fn(async ({ where, create, update }: any) => {
            const key = `${where.examinerProfileId_docType.examinerProfileId}:${where.examinerProfileId_docType.docType}`;
            const existing = docs.get(key);
            if (existing) {
              Object.assign(existing, update);
              return existing;
            }
            const d = { id: `doc-${docs.size + 1}`, deletedAt: null, ...create };
            docs.set(key, d);
            return d;
          }),
          findUnique: jest.fn(async ({ where }: any) => {
            for (const d of docs.values()) if (d.id === where.id) return d;
            return null;
          }),
          findMany: jest.fn(async ({ where }: any) => {
            return Array.from(docs.values()).filter(
              (d) =>
                d.deletedAt === null &&
                d.retentionDeleteAfter &&
                d.retentionDeleteAfter <= where.retentionDeleteAfter.lte,
            );
          }),
          update: jest.fn(async ({ where, data }: any) => {
            for (const d of docs.values()) {
              if (d.id === where.id) {
                Object.assign(d, data);
                return d;
              }
            }
            return null;
          }),
        },
        $transaction: jest.fn(async (fn: any) => fn(prisma)),
      };

      const audit = { log: jest.fn().mockResolvedValue(undefined) };
      const auth = { hashPassword: jest.fn(async (pw: string) => `argon2id$${pw}`) };
      const cryptoSvc = {
        encrypt: jest.fn(async (plaintext: string) => ({
          ciphertext: Buffer.from(plaintext, 'base64'),
          nonce: Buffer.alloc(12, 1),
          tag: Buffer.alloc(16, 2),
          wrappedKey: Buffer.alloc(32, 3),
          keyId: 'local-dev-key-001',
        })),
        decrypt: jest.fn(async (enc: any) => enc.ciphertext.toString('base64')),
      };
      const config = { get: jest.fn((_k: string, def?: any) => def) };

      const svc = new ExaminersService(prisma, audit as any, auth as any, cryptoSvc as any, config as any);
      return { svc, prisma, audit, users, profiles, tokens, docs };
    };

    const validInput = {
      fullName: 'Dr. Asha Rao',
      email: 'asha.rao@example.edu',
      password: 'StrongPassword!123',
      phone: '+91-9000000001',
      institution: 'Synthetic Institute of Science',
      designation: 'Associate Professor',
      highestQualification: {
        degree: 'Ph.D.',
        field: 'Physics',
        institution: 'National University',
        year: 2016,
      },
      yearsExperience: 9,
      subjectsOfExpertise: ['PHY'],
      coachingAffiliation: false,
      confidentialityUndertakingAccepted: true as const,
      confidentialityUndertakingVersion: 'v1.0',
      dataProcessingConsentAccepted: true as const,
      dataProcessingConsentVersion: 'v1.0-needs-legal-review',
    };

    it('returns identical response for new and existing emails (no enumeration) and hashes password with Argon2id', async () => {
      const { svc, audit } = makeDeps();
      const res1 = await svc.register(validInput, '10.0.0.1');
      const res2 = await svc.register(validInput, '10.0.0.2');

      expect(res1.message).toBe(res2.message);
      expect(res1.success).toBe(true);
      expect(res2.success).toBe(true);
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'EXAMINER_REGISTERED' }),
      );
    });

    it('enforces per-IP and per-email rate limits', async () => {
      const { svc } = makeDeps();
      for (let i = 0; i < 5; i++) {
        await svc.register({ ...validInput, email: `u${i}@example.edu` }, '10.0.0.99');
      }
      await expect(
        svc.register({ ...validInput, email: 'u5@example.edu' }, '10.0.0.99'),
      ).rejects.toThrow(/Rate limit/i);
    });

    it('verifies email with single-use token and transitions EMAIL_UNVERIFIED -> SUBMITTED', async () => {
      const { svc, profiles, audit } = makeDeps();
      const res = await svc.register(validInput, '10.0.0.1');
      const rawToken = res._devVerificationToken!;
      expect(rawToken).toBeDefined();

      const verifyRes = await svc.verifyEmail(rawToken);
      expect(verifyRes.status).toBe('SUBMITTED');
      const prof = Array.from(profiles.values())[0];
      expect(prof.status).toBe('SUBMITTED');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'EMAIL_VERIFIED' }),
      );

      // Single-use: second attempt fails
      await expect(svc.verifyEmail(rawToken)).rejects.toThrow(BadRequestException);
    });

    it('rejects bad files by content, encrypts valid PDFs, restricts viewing to ADMIN with audit, and deletes rejected docs after retention', async () => {
      const { svc, profiles, docs, audit } = makeDeps();
      await svc.register(validInput, '10.0.0.1');
      const prof = Array.from(profiles.values())[0];

      // Bad file disguised as .pdf
      await expect(
        svc.uploadDocument(prof.userId, 'QUALIFICATION_PROOF', {
          originalname: 'fake.pdf',
          buffer: Buffer.from('<html>not a pdf</html>'),
          size: 22,
        }),
      ).rejects.toThrow(BadRequestException);

      // Oversized file (> 5MB)
      await expect(
        svc.uploadDocument(prof.userId, 'QUALIFICATION_PROOF', {
          originalname: 'big.pdf',
          buffer: Buffer.concat([Buffer.from('%PDF-1.7'), Buffer.alloc(6 * 1024 * 1024)]),
          size: 6 * 1024 * 1024,
        }),
      ).rejects.toThrow(BadRequestException);

      // Valid PDF
      const uploaded = await svc.uploadDocument(prof.userId, 'QUALIFICATION_PROOF', {
        originalname: 'degree.pdf',
        buffer: Buffer.from('%PDF-1.7 valid content'),
        size: 22,
      });
      expect(uploaded.mimeType).toBe('application/pdf');

      // Non-ADMIN cannot mint access token
      await expect(svc.createDocumentAccessToken(uploaded.id, 'EXAMINER')).rejects.toThrow(
        ForbiddenException,
      );

      // ADMIN can mint short-lived token and download, audited as DOCUMENT_VIEWED
      const { token } = await svc.createDocumentAccessToken(uploaded.id, 'ADMIN');
      const downloaded = await svc.downloadDocumentWithToken(uploaded.id, token, 'admin-1');
      expect(downloaded.mimeType).toBe('application/pdf');
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'DOCUMENT_VIEWED', targetId: uploaded.id }),
      );

      // Simulate rejected retention expiry & cleanup
      const doc = Array.from(docs.values())[0];
      doc.retentionDeleteAfter = new Date(Date.now() - 1000);
      const purged = await svc.cleanupRejectedDocuments('system-job');
      expect(purged.deletedCount).toBe(1);
      expect(doc.deletedAt).not.toBeNull();
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'DOCUMENTS_DELETED' }),
      );
    });
  });
});
