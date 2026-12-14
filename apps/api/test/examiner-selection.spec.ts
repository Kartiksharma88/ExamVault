import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ExaminersService } from '../src/examiners/examiners.service';

describe('Admin Verification & Examiner Selection (Milestone d)', () => {
  const makeService = (requireTwoAdminSelection = true) => {
    const profiles = new Map<string, any>([
      [
        'prof-1',
        {
          id: 'prof-1',
          userId: '00000000-0000-0000-0000-000000000003',
          status: 'SUBMITTED',
          coachingAffiliation: true,
          coachingDetails: 'Part-time test prep',
          quarantined: false,
          subjectsOfExpertise: ['PHY'],
          highestDegree: 'PhD',
          highestField: 'Physics',
        },
      ],
    ]);
    const proposals = new Map<string, any>();
    const assignments = new Map<string, any>();

    const prisma: any = {
      examinerProfile: {
        findUnique: jest.fn(async ({ where }: any) => {
          for (const p of profiles.values()) {
            if ((where.id && p.id === where.id) || (where.userId && p.userId === where.userId)) return p;
          }
          return null;
        }),
        update: jest.fn(async ({ where, data }: any) => {
          const p = profiles.get(where.id);
          Object.assign(p, data);
          return p;
        }),
      },
      examinerDocument: {
        updateMany: jest.fn().mockResolvedValue({ count: 2 }),
      },
      approvalPolicy: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'pol-1',
          requireTwoAdminSelection,
        }),
      },
      examinerSelectionProposal: {
        create: jest.fn(async ({ data }: any) => {
          const pr = { id: `prop-${proposals.size + 1}`, ...data };
          proposals.set(pr.id, pr);
          return pr;
        }),
        findUnique: jest.fn(async ({ where }: any) => proposals.get(where.id) || null),
        update: jest.fn(async ({ where, data }: any) => {
          const pr = proposals.get(where.id);
          Object.assign(pr, data);
          return pr;
        }),
      },
      examinerAssignment: {
        upsert: jest.fn(async ({ where, create, update }: any) => {
          const k = `${where.examId_subjectId_examinerId.examId}:${where.examId_subjectId_examinerId.subjectId}:${where.examId_subjectId_examinerId.examinerId}`;
          const existing = assignments.get(k);
          if (existing) {
            Object.assign(existing, update);
            return existing;
          }
          const a = { id: `asg-${assignments.size + 1}`, ...create };
          assignments.set(k, a);
          return a;
        }),
        findFirst: jest.fn(async ({ where }: any) => {
          for (const a of assignments.values()) {
            if (
              a.examinerId === where.examinerId &&
              a.subjectId === where.subjectId &&
              a.status === 'ACTIVE' &&
              a.validFrom <= where.validFrom.lte &&
              a.validTo >= where.validTo.gte
            ) {
              return a;
            }
          }
          return null;
        }),
      },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };

    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const auth = { verifyStepUpTotp: jest.fn().mockResolvedValue(true) };
    const cryptoSvc = {};
    const config = { get: jest.fn((_k: string, d?: any) => d) };

    const svc = new ExaminersService(prisma, audit as any, auth as any, cryptoSvc as any, config as any);
    return { svc, profiles, proposals, assignments, audit };
  };

  it('requires VERIFIED status before selection and enforces two-admin approval', async () => {
    const { svc, profiles } = makeService(true);
    const validFrom = new Date(Date.now() - 3600_000).toISOString();
    const validTo = new Date(Date.now() + 86400_000).toISOString();

    // Unverified (SUBMITTED) examiner cannot be selected
    await expect(
      svc.proposeSelection(
        { examId: '00000000-0000-0000-0000-000000000001', subjectId: '00000000-0000-0000-0000-000000000002', examinerId: '00000000-0000-0000-0000-000000000003', validFrom, validTo },
        'admin-1',
      ),
    ).rejects.toThrow(BadRequestException);

    // Admin verifies examiner with mandatory reason
    await svc.verifyOrRejectApplicant('prof-1', 'VERIFY', 'Credentials verified despite coaching flag', 'admin-1');
    expect(profiles.get('prof-1').status).toBe('VERIFIED');

    // Propose selection
    const propRes = await svc.proposeSelection(
      { examId: '00000000-0000-0000-0000-000000000001', subjectId: '00000000-0000-0000-0000-000000000002', examinerId: '00000000-0000-0000-0000-000000000003', validFrom, validTo },
      'admin-1',
    );
    expect(propRes.twoAdminRequired).toBe(true);

    // Same admin cannot approve their own proposal
    await expect(
      svc.approveSelectionProposal(propRes.proposal!.id, { decision: 'APPROVE' }, 'admin-1'),
    ).rejects.toThrow(ForbiddenException);

    // Second admin approves -> assignment is ACTIVE
    const approved = await svc.approveSelectionProposal(
      propRes.proposal!.id,
      { decision: 'APPROVE' },
      'admin-2',
    );
    expect((approved as any).assignment.status).toBe('ACTIVE');

    // Active assignment passes for selected subject, fails with 403 for unselected subject
    await expect(
      svc.assertActiveAssignment('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000002'),
    ).resolves.toBeDefined();
    await expect(
      svc.assertActiveAssignment('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000099'),
    ).rejects.toThrow(ForbiddenException);
  });
});
