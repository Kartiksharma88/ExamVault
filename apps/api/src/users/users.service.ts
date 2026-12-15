import { Injectable, ConflictException, NotFoundException, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class UsersService {
  constructor(
    private prisma: PrismaService,
    private authService: AuthService,
    private audit: AuditService,
  ) {}

  async create(
    data: { email: string; name: string; role: string; password: string; subjectIds?: string[] },
    actorId: string,
  ) {
    if (data.role === 'REVIEWER' || data.role === 'MODERATOR') {
      throw new BadRequestException('REVIEWER and MODERATOR roles have been removed');
    }

    // Check for existing email
    const existing = await this.prisma.user.findUnique({ where: { email: data.email } });
    if (existing) {
      throw new ConflictException('Email already in use');
    }

    const passwordHash = await this.authService.hashPassword(data.password);

    const user = await this.prisma.user.create({
      data: {
        email: data.email,
        name: data.name,
        role: data.role as any,
        passwordHash,
        mfaEnabled: true,
        mustSetupMfa: false,
        ...(data.subjectIds && data.subjectIds.length > 0 && {
          userSubjectExpertise: {
            create: data.subjectIds.map((subjectId) => ({ subjectId })),
          },
        }),
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        mfaEnabled: true,
        userSubjectExpertise: {
          select: {
            subjectId: true,
            subject: { select: { id: true, name: true, code: true } },
          },
        },
        createdAt: true,
        updatedAt: true,
      },
    });

    await this.audit.log({
      actorId,
      action: 'USER_CREATE',
      targetType: 'user',
      targetId: user.id,
      metadata: { role: data.role, email: data.email, subjectIds: data.subjectIds },
    });

    return user;
  }

  async findAll() {
    const users = await this.prisma.user.findMany({
      where: {
        isActive: true,
        role: { notIn: ['AI_SERVICE', 'AI_APPROVER', 'CUSTODIAN', 'REVIEWER', 'MODERATOR'] as any },
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        mfaEnabled: true,
        isActive: true,
        userSubjectExpertise: {
          where: { subject: { isActive: true } },
          select: {
            subjectId: true,
            subject: { select: { id: true, name: true, code: true } },
          },
        },
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const userIds = users.map((u) => u.id);
    const [profiles, assignments] = await Promise.all([
      this.prisma.examinerProfile.findMany({
        where: { userId: { in: userIds } },
        select: {
          id: true,
          userId: true,
          fullName: true,
          phone: true,
          institution: true,
          designation: true,
          highestDegree: true,
          highestField: true,
          highestInstitution: true,
          highestYear: true,
          yearsExperience: true,
          subjectsOfExpertise: true,
          priorExperience: true,
          coachingAffiliation: true,
          coachingDetails: true,
          status: true,
          rejectionReason: true,
          quarantined: true,
          verifiedAt: true,
          documents: {
            where: { deletedAt: null },
            select: {
              id: true,
              docType: true,
              originalFilename: true,
              mimeType: true,
              sizeBytes: true,
              createdAt: true,
            },
          },
        },
      }),
      this.prisma.examinerAssignment.findMany({
        where: { examinerId: { in: userIds }, status: 'ACTIVE' },
        select: {
          id: true,
          examinerId: true,
          examId: true,
          subjectId: true,
          status: true,
          validFrom: true,
          validTo: true,
        },
      }),
    ]);

    const profileMap = new Map(profiles.map((p) => [p.userId, p]));
    const assignMap = new Map<string, typeof assignments>();
    for (const a of assignments) {
      const list = assignMap.get(a.examinerId) || [];
      list.push(a);
      assignMap.set(a.examinerId, list);
    }

    return users.map((u) => ({
      ...u,
      examinerProfile: profileMap.get(u.id) || null,
      activeAssignments: assignMap.get(u.id) || [],
    }));
  }

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        mfaEnabled: true,
        isActive: true,
        userSubjectExpertise: {
          select: {
            subjectId: true,
            subject: { select: { id: true, name: true, code: true } },
          },
        },
        createdAt: true,
        updatedAt: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async assignSubjects(userId: string, subjectIds: string[], actorId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const profile = await this.prisma.examinerProfile.findUnique({
      where: { userId },
      select: { status: true, quarantined: true },
    });

    const subjects = subjectIds.length
      ? await this.prisma.subject.findMany({
          where: { id: { in: subjectIds }, isActive: true },
          select: { id: true, examId: true },
        })
      : [];

    const now = new Date();
    const validFrom = new Date(now.getTime() - 60_000);
    const validTo = new Date(now.getTime() + 180 * 86400_000);

    await this.prisma.$transaction(async (tx) => {
      await tx.userSubjectExpertise.deleteMany({ where: { userId } });
      for (const sId of subjectIds) {
        await tx.userSubjectExpertise.create({
          data: { userId, subjectId: sId },
        });
      }

      // Sync active ExaminerAssignments if user is verified (or admin-created without profile)
      const isApprovedExaminer = !profile || (profile.status === 'VERIFIED' && !profile.quarantined);
      if (user.role === 'EXAMINER' && isApprovedExaminer) {
        // Suspend any existing active assignments not in the new subjectIds
        await tx.examinerAssignment.updateMany({
          where: {
            examinerId: userId,
            status: 'ACTIVE',
            ...(subjectIds.length > 0 ? { subjectId: { notIn: subjectIds } } : {}),
          },
          data: { status: 'SUSPENDED' },
        });

        for (const sub of subjects) {
          await tx.examinerAssignment.upsert({
            where: {
              examId_subjectId_examinerId: {
                examId: sub.examId,
                subjectId: sub.id,
                examinerId: userId,
              },
            },
            update: {
              status: 'ACTIVE',
              validFrom,
              validTo,
              approvedById: actorId,
            },
            create: {
              examId: sub.examId,
              subjectId: sub.id,
              examinerId: userId,
              status: 'ACTIVE',
              selectedById: actorId,
              approvedById: actorId,
              validFrom,
              validTo,
            },
          });
        }
      }
    });

    await this.audit.log({
      actorId,
      action: 'USER_SUBJECTS_UPDATE',
      targetType: 'user',
      targetId: userId,
      metadata: { subjectIds },
    });

    return this.findById(userId);
  }

  async update(
    id: string,
    data: { name?: string; role?: string },
    actorId: string,
  ) {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) throw new NotFoundException('User not found');

    const updated = await this.prisma.user.update({
      where: { id },
      data: {
        ...(data.name && { name: data.name }),
        ...(data.role && { role: data.role as any }),
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        mfaEnabled: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    if (data.role && data.role !== user.role) {
      await this.audit.log({
        actorId,
        action: 'ROLE_CHANGE',
        targetType: 'user',
        targetId: id,
        metadata: { oldRole: user.role, newRole: data.role },
      });
    }

    await this.audit.log({
      actorId,
      action: 'USER_UPDATE',
      targetType: 'user',
      targetId: id,
      metadata: { fields: Object.keys(data) },
    });

    return updated;
  }

  async deactivate(id: string, actorId: string) {
    await this.prisma.user.update({
      where: { id },
      data: { isActive: false },
    });

    await this.audit.log({
      actorId,
      action: 'USER_DELETE',
      targetType: 'user',
      targetId: id,
    });

    return { success: true };
  }
}
