/**
 * Synthetic Seed Script for ExamVault (Section 16)
 * All data is plainly synthetic — never real personal data or real exam questions.
 */
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import * as crypto from 'crypto';

const prisma = new PrismaClient();

async function hashPw(pw: string) {
  return argon2.hash(pw, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });
}

function makeCommitment(stem: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  return crypto.createHash('sha256').update(`${stem}|${salt}`).digest('hex');
}

async function main() {
  console.log('Deactivating legacy JEE exam data & seeding ExamVault NEET-style dataset...');

  // Deactivate old exams/subjects/policies & supersede old versions (append-only tables are never deleted)
  await prisma.exam.updateMany({ data: { isActive: false } });
  await prisma.subject.updateMany({ data: { isActive: false } });
  await prisma.approvalPolicy.updateMany({ data: { isActive: false } });
  await prisma.questionVersion.updateMany({
    where: { supersededAt: null },
    data: { supersededAt: new Date() },
  });
  await prisma.examinerAssignment.deleteMany({});
  await prisma.examinerSelectionProposal.deleteMany({});
  await prisma.aiCalibrationReport.deleteMany({});
  await prisma.paperCorpusQuestion.deleteMany({});
  await prisma.paperCorpus.deleteMany({});

  const adminPw = await hashPw(process.env.SEED_ADMIN_PASSWORD || 'Admin@ExamVault2024!');
  const examPw = await hashPw('Examiner@2024!pass');
  const audPw = await hashPw('Auditor123!@#$');

  // 1. 3 Admins
  const admins = [];
  for (let i = 1; i <= 3; i++) {
    const email = i === 1 ? 'admin@examvault.local' : `admin${i}@examvault.local`;
    const u = await prisma.user.upsert({
      where: { email },
      update: { isActive: true },
      create: {
        email,
        name: `Synthetic Admin ${i}`,
        passwordHash: adminPw,
        role: 'ADMIN',
        mfaEnabled: false,
        mustSetupMfa: false,
        isActive: true,
      },
    });
    admins.push(u);
  }

  // 1 Auditor
  await prisma.user.upsert({
    where: { email: 'auditor@examvault.local' },
    update: { isActive: true },
    create: {
      email: 'auditor@examvault.local',
      name: 'Synthetic Auditor',
      passwordHash: audPw,
      role: 'AUDITOR',
      mfaEnabled: false,
      mustSetupMfa: false,
      isActive: true,
    },
  });

  // 2. Exam (SYNTHETIC NEET-style)
  const exam = await prisma.exam.create({
    data: {
      name: 'SYNTHETIC-NEET-Style 2026 (Demo Only)',
      description: 'Synthetic 180-question 4-section benchmark exam (NOT real NMC syllabus).',
      aiIntakeStatus: 'NOT_CALIBRATED',
      isActive: true,
    },
  });

  // 3. 4 Sections & 6 synthetic topics each
  const sectionSpecs = [
    { code: 'PHY', name: 'Physics' },
    { code: 'CHE', name: 'Chemistry' },
    { code: 'BOT', name: 'Botany' },
    { code: 'ZOO', name: 'Zoology' },
  ];
  const subjects: Array<{ id: string; code: string; name: string; topics: Array<{ id: string; name: string }> }> = [];

  for (const spec of sectionSpecs) {
    const sub = await prisma.subject.create({
      data: { examId: exam.id, code: spec.code, name: spec.name, isActive: true },
    });
    const topics = [];
    for (let t = 1; t <= 6; t++) {
      const top = await prisma.topic.create({
        data: { subjectId: sub.id, name: `${spec.name} Synthetic Topic ${t}`, isActive: true },
      });
      topics.push(top);
    }
    subjects.push({ id: sub.id, code: sub.code, name: sub.name, topics });
  }

  // 4. Policy (cap=5, multiplier=10, paperQuestionCount=45, DEMO calibration thresholds)
  const policy = await prisma.approvalPolicy.create({
    data: {
      examId: exam.id,
      version: 1,
      examinerShareCapPercent: 5,
      bankMultiplier: 10,
      paperQuestionCount: 45,
      requireTwoAdminSelection: true,
      duplicateMediumAction: 'REJECT',
      aiRunsSolve: 3,
      minKeyAgreement: 3,
      stabilityMin: 3,
      aiRunCount: 3,
      topicConfidenceMin: 0.8,
      difficultyGapTolerance: 30,
      perLineageAttemptLimit: 5,
      submissionRatePerMin: 5,
      submissionRatePerDay: 50,
      minWrongKeyDetectionRate: 0.85,
      maxFalseRejectRate: 0.20,
      proposedById: admins[0].id,
      approvedById: admins[1].id,
      isActive: true,
    },
  });

  // 5. Calibration Report (DEMO) & OPEN Gate
  const calReport = await prisma.aiCalibrationReport.create({
    data: {
      examId: exam.id,
      modelId: 'mock-deterministic-v1',
      modelDigest: '2026-12-01',
      promptTemplateVersion: 'v1.0.0',
      minWrongKeyDetectionRate: 0.85,
      maxFalseRejectRate: 0.20,
      measuredWrongKeyDetectionRate: 1.0,
      measuredFalseRejectRate: 0.0,
      reportJson: { isSyntheticDemo: true },
      reportMarkdown: '# DEMO Synthetic Calibration Report\nFor MockProvider CI only.',
      isDemo: true,
      status: 'APPROVED',
      importedById: admins[0].id,
      approvedById: admins[1].id,
      approvedAt: new Date(),
    },
  });

  await prisma.exam.update({
    where: { id: exam.id },
    data: { aiIntakeStatus: 'OPEN', activeCalibrationId: calReport.id },
  });

  // 6. Seed Blueprint (SYNTHETIC NEET-style)
  const bpContent = {
    examId: exam.id,
    name: 'SYNTHETIC NEET-Style Blueprint (4x45 = 180)',
    durationSeconds: 10800,
    totalQuestions: 180,
    totalMarks: 720,
    examiner_caps: { section_percent: 5, paper_percent: 5 },
    sections: subjects.map((s) => ({
      code: s.code,
      name: s.name,
      subjectId: s.id,
      allowedQuestionTypes: ['MCQ_SINGLE'],
      count: 45,
      totalMarks: 180,
      negativeMarksAllowed: true,
      topicQuotas: s.topics.map((t) => ({ topicId: t.id, min: 5, max: 10 })),
      difficultyBins: {
        EASY: { min: 12, max: 18 },
        MEDIUM: { min: 18, max: 24 },
        HARD: { min: 6, max: 12 },
      },
      allowedMarksValues: [4],
    })),
    difficulty: { targetMean: 50, meanTolerance: 5 },
    time: { minRatio: 0.85, maxRatio: 1.0 },
    exposure: {
      maxTotalUses: 3,
      cooldownPapers: 2,
      overlap: { recentPapersM: 3, maxSharedQuestionsPerPaper: 1 },
    },
    sets: { count: 1 },
    solver: { timeLimitSeconds: 60, requireOptimal: false, minPoolMultiplier: 10 },
    csv: { bom: true, formulaGuard: true, profileDefault: 'GENERIC_CSV', includeSolutions: false },
  };

  const bp = await prisma.examBlueprint.create({
    data: { examId: exam.id, name: bpContent.name, createdById: admins[0].id },
  });
  await prisma.blueprintVersion.create({
    data: {
      blueprintId: bp.id,
      versionNo: 1,
      content: bpContent as any,
      versionHash: crypto.createHash('sha256').update(JSON.stringify(bpContent)).digest('hex'),
      isApproved: true,
      proposerId: admins[0].id,
      approverId: admins[1].id,
      approvedAt: new Date(),
    },
  });

  // 7. 28 Verified Examiners assigned to all 4 sections
  const examiners = [];
  const now = new Date();
  const validTo = new Date(now.getTime() + 180 * 86400_000);
  for (let i = 1; i <= 28; i++) {
    const email = `examiner${i}@examvault.local`;
    const u = await prisma.user.upsert({
      where: { email },
      update: { isActive: true },
      create: {
        email,
        name: `Synthetic Examiner ${i}`,
        passwordHash: examPw,
        role: 'EXAMINER',
        mfaEnabled: false,
        mustSetupMfa: false,
        isActive: true,
      },
    });
    await prisma.examinerProfile.upsert({
      where: { userId: u.id },
      update: { status: 'VERIFIED' },
      create: {
        userId: u.id,
        fullName: `Synthetic Examiner ${i}`,
        email,
        phone: `+91-9000000${String(i).padStart(3, '0')}`,
        institution: `Synthetic College ${((i - 1) % 7) + 1}`,
        designation: 'Assistant Professor',
        highestDegree: 'Ph.D.',
        highestField: 'Science',
        highestInstitution: 'Synthetic National University',
        highestYear: 2018,
        yearsExperience: 5 + (i % 10),
        subjectsOfExpertise: ['PHY', 'CHE', 'BOT', 'ZOO'],
        coachingAffiliation: false,
        status: 'VERIFIED',
        verifiedById: admins[0].id,
        verifiedAt: now,
        emailVerifiedAt: now,
      },
    });
    for (const s of subjects) {
      await prisma.examinerAssignment.upsert({
        where: { examId_subjectId_examinerId: { examId: exam.id, subjectId: s.id, examinerId: u.id } },
        update: { status: 'ACTIVE' },
        create: {
          examId: exam.id,
          subjectId: s.id,
          examinerId: u.id,
          status: 'ACTIVE',
          selectedById: admins[0].id,
          approvedById: admins[1].id,
          validFrom: new Date(now.getTime() - 3600_000),
          validTo,
        },
      });
    }
    examiners.push(u);
  }

  // 8. Sample applicants in each registration state
  for (const st of ['EMAIL_UNVERIFIED', 'SUBMITTED', 'REJECTED'] as const) {
    const email = `applicant.${st.toLowerCase()}@examvault.local`;
    const u = await prisma.user.upsert({
      where: { email },
      update: {},
      create: {
        email,
        name: `Synthetic Applicant (${st})`,
        passwordHash: examPw,
        role: 'EXAMINER',
        mfaEnabled: false,
        mustSetupMfa: true,
        isActive: true,
      },
    });
    await prisma.examinerProfile.upsert({
      where: { userId: u.id },
      update: { status: st },
      create: {
        userId: u.id,
        fullName: `Synthetic Applicant (${st})`,
        email,
        phone: '+91-9000099999',
        institution: 'Synthetic State College',
        designation: 'Lecturer',
        highestDegree: 'M.Sc.',
        highestField: 'Physics',
        highestInstitution: 'Synthetic University',
        highestYear: 2020,
        yearsExperience: 3,
        subjectsOfExpertise: ['PHY'],
        coachingAffiliation: st === 'REJECTED',
        coachingDetails: st === 'REJECTED' ? 'Active coaching faculty' : null,
        status: st,
        rejectionReason: st === 'REJECTED' ? 'Active coaching conflict' : null,
      },
    });
  }

  // 9. Bank of 480 APPROVED synthetic questions per section (round-robin across 28 examiners -> max 18 <= 22)
  const dummyEnc = Buffer.from('synthetic-encrypted-payload');
  const dummyNonce = Buffer.alloc(12, 1);
  const dummyTag = Buffer.alloc(16, 2);
  const dummyKey = Buffer.alloc(32, 3);

  for (const sub of subjects) {
    const qRows: any[] = [];
    const appRows: any[] = [];
    const qvRows: any[] = [];
    const runSuffix = Date.now().toString(36).slice(-4).toUpperCase();

    for (let q = 0; q < 480; q++) {
      const ex = examiners[q % examiners.length];
      const topic = sub.topics[q % sub.topics.length];
      const diff = q % 3 === 0 ? 25 : q % 3 === 1 ? 50 : 80;
      const qId = crypto.randomUUID();
      const humanId = `EV-${sub.code}${runSuffix}-${String(q + 1).padStart(4, '0')}`;
      const commitment = makeCommitment(humanId);

      qRows.push({
        id: qId,
        humanId,
        authorId: ex.id,
        subjectId: sub.id,
        topicId: topic.id,
        type: 'MCQ_SINGLE',
        difficulty: diff,
        cognitiveLevel: 'APPLY',
        marks: 4,
        negativeMarks: 1,
        estimatedTime: 55,
        language: 'EN',
        currentVersion: 1,
      });

      appRows.push({
        questionId: qId,
        versionNo: 1,
        contentCommitment: commitment,
        modelId: 'mock-deterministic-v1',
        modelDigest: '2026-12-01',
        promptTemplateVersion: 'v1.0.0',
        policySnapshotId: policy.id,
        mechanicalResults: { passed: true, duplicateRisk: 'NONE', reasonCodes: [] },
        decisionInputs: {
          agreementCount: 3,
          modalFrequency: 3,
          aiDifficultyMedian: diff,
          aiTimeMedian: 55,
          examinerDifficulty: diff,
          examinerTimeSeconds: 55,
          flags: [],
        },
        finalDifficulty: diff,
        finalTimeSeconds: 55,
        difficultySource: 'COMBINED_ESTIMATE',
        signature: 'synthetic-seed-signature',
      });

      qvRows.push({
        questionId: qId,
        lineageId: qId,
        versionNo: 1,
        status: 'APPROVED',
        authorId: ex.id,
        encryptedContent: dummyEnc,
        contentNonce: dummyNonce,
        contentTag: dummyTag,
        encryptedContentKey: dummyKey,
        encryptedAnswer: dummyEnc,
        answerNonce: dummyNonce,
        answerTag: dummyTag,
        encryptedAnswerKey: dummyKey,
        contentCommitment: commitment,
        keyId: 'local-dev-key-001',
        finalDifficulty: diff,
        finalTimeSeconds: 55,
        finalDifficultySource: 'COMBINED_ESTIMATE',
      });
    }

    await prisma.question.createMany({ data: qRows });
    await prisma.aiIntakeApproval.createMany({ data: appRows });
    await prisma.questionVersion.createMany({ data: qvRows });
  }

  // 10. Previous-year corpus fixture
  const corpus = await prisma.paperCorpus.create({
    data: {
      name: 'SYNTHETIC Previous-Year Corpus Fixture',
      sourceLabel: 'SYNTHETIC-PYQ-2020-2025',
      licenceNote: 'Synthetic test fixture only',
      importedById: admins[0].id,
      status: 'ACTIVE',
      indexStatus: 'READY',
      questionCount: 1,
    },
  });
  const stem = 'SYNTHETIC-PYQ: A particle moves with uniform acceleration 2 m/s^2 from rest. Velocity after 5 s is:';
  await prisma.paperCorpusQuestion.create({
    data: {
      corpusId: corpus.id,
      sourceExam: 'SYNTHETIC-NEET',
      year: 2024,
      questionNo: 'Q1',
      language: 'en',
      questionType: 'MCQ_SINGLE',
      stem,
      options: ['5 m/s', '10 m/s', '15 m/s', '20 m/s'],
      subject: 'Physics',
      topic: 'Kinematics',
      correctAnswer: 'B',
      stemHash: crypto.createHash('sha256').update(stem).digest('hex'),
      combinedHash: crypto.createHash('sha256').update(stem).digest('hex'),
      maskedHash: crypto.createHash('sha256').update(stem).digest('hex'),
    },
  });

  console.log('Seed complete: 3 admins, 28 verified examiners, 4x480=1920 synthetic approved questions.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
