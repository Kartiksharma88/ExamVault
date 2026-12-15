/**
 * Seed Script for ExamVault
 * Populates realistic NEET-UG examination data, faculty examiners, and past-paper reference items.
 */
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import * as crypto from 'crypto';

const prisma = new PrismaClient();

const REALISTIC_EXAMINERS = [
  { name: 'Dr. Priya Sharma', inst: 'All India Institute of Medical Sciences, New Delhi', deg: 'Ph.D.', field: 'Physics', univ: 'University of Delhi', spec: 'PHY', exp: 11, desig: 'Associate Professor' },
  { name: 'Prof. Rajesh Verma', inst: 'Indian Institute of Technology, Delhi', deg: 'Ph.D.', field: 'Organic Chemistry', univ: 'IIT Kanpur', spec: 'CHE', exp: 14, desig: 'Professor' },
  { name: 'Dr. Ananya Iyer', inst: 'University of Madras, Chennai', deg: 'Ph.D.', field: 'Botany', univ: 'IISc Bengaluru', spec: 'BOT', exp: 9, desig: 'Assistant Professor' },
  { name: 'Dr. Vikram Malhotra', inst: 'Maulana Azad Medical College, New Delhi', deg: 'M.D.', field: 'Human Physiology', univ: 'AIIMS New Delhi', spec: 'ZOO', exp: 12, desig: 'Associate Professor' },
  { name: 'Prof. Sunita Kulkarni', inst: 'Savitribai Phule Pune University', deg: 'Ph.D.', field: 'Condensed Matter Physics', univ: 'Pune University', spec: 'PHY', exp: 15, desig: 'Professor' },
  { name: 'Dr. Arvind Nair', inst: 'Banaras Hindu University, Varanasi', deg: 'Ph.D.', field: 'Physical Chemistry', univ: 'BHU Varanasi', spec: 'CHE', exp: 10, desig: 'Associate Professor' },
  { name: 'Dr. Meenakshi Rao', inst: 'Osmania University, Hyderabad', deg: 'Ph.D.', field: 'Plant Physiology', univ: 'University of Hyderabad', spec: 'BOT', exp: 8, desig: 'Assistant Professor' },
  { name: 'Dr. Siddharth Sen', inst: 'Calcutta Medical College, Kolkata', deg: 'Ph.D.', field: 'Zoology & Genetics', univ: 'University of Calcutta', spec: 'ZOO', exp: 13, desig: 'Associate Professor' },
  { name: 'Dr. Neha Gupta', inst: 'Miranda House, University of Delhi', deg: 'Ph.D.', field: 'Optics & Photonics', univ: 'University of Delhi', spec: 'PHY', exp: 7, desig: 'Assistant Professor' },
  { name: 'Prof. Harish Chandra', inst: 'Jawaharlal Nehru University, New Delhi', deg: 'Ph.D.', field: 'Inorganic Chemistry', univ: 'JNU New Delhi', spec: 'CHE', exp: 16, desig: 'Professor' },
  { name: 'Dr. Kavitha Krishnan', inst: 'Presidency College, Chennai', deg: 'Ph.D.', field: 'Plant Biotechnology', univ: 'Anna University', spec: 'BOT', exp: 10, desig: 'Associate Professor' },
  { name: 'Dr. Amitabh Tiwari', inst: 'King George Medical University, Lucknow', deg: 'M.D.', field: 'Anatomy & Zoology', univ: 'KGMU Lucknow', spec: 'ZOO', exp: 11, desig: 'Associate Professor' },
  { name: 'Dr. Pooja Deshmukh', inst: 'Institute of Chemical Technology, Mumbai', deg: 'Ph.D.', field: 'Nuclear Physics', univ: 'Mumbai University', spec: 'PHY', exp: 9, desig: 'Assistant Professor' },
  { name: 'Dr. Manish Agarwal', inst: 'St. Stephen College, New Delhi', deg: 'Ph.D.', field: 'Analytical Chemistry', univ: 'University of Delhi', spec: 'CHE', exp: 12, desig: 'Associate Professor' },
  { name: 'Dr. Rekha Menon', inst: 'Cochin University of Science & Technology', deg: 'Ph.D.', field: 'Ecology & Botany', univ: 'CUSAT Kochi', spec: 'BOT', exp: 8, desig: 'Assistant Professor' },
  { name: 'Dr. Pranav Joshi', inst: 'Grant Government Medical College, Mumbai', deg: 'Ph.D.', field: 'Neurobiology', univ: 'TIFR Mumbai', spec: 'ZOO', exp: 14, desig: 'Professor' },
  { name: 'Dr. Shalini Bansal', inst: 'Panjab University, Chandigarh', deg: 'Ph.D.', field: 'Electromagnetism', univ: 'Panjab University', spec: 'PHY', exp: 10, desig: 'Associate Professor' },
  { name: 'Dr. Vivek Chaturvedi', inst: 'Indian Institute of Science Education & Research, Bhopal', deg: 'Ph.D.', field: 'Chemical Kinetics', univ: 'IIT Bombay', spec: 'CHE', exp: 7, desig: 'Assistant Professor' },
  { name: 'Dr. Nandini Chatterjee', inst: 'Jadavpur University, Kolkata', deg: 'Ph.D.', field: 'Genetics & Cytology', univ: 'Jadavpur University', spec: 'BOT', exp: 11, desig: 'Associate Professor' },
  { name: 'Dr. Rakesh Bhatia', inst: 'Postgraduate Institute of Medical Education & Research', deg: 'Ph.D.', field: 'Immunology & Zoology', univ: 'PGIMER Chandigarh', spec: 'ZOO', exp: 13, desig: 'Associate Professor' },
  { name: 'Dr. Deepika Reddy', inst: 'National Institute of Technology, Warangal', deg: 'Ph.D.', field: 'Thermodynamics & Mechanics', univ: 'IIT Madras', spec: 'PHY', exp: 8, desig: 'Assistant Professor' },
  { name: 'Dr. Suresh Pillai', inst: 'University of Kerala, Thiruvananthapuram', deg: 'Ph.D.', field: 'Coordination Chemistry', univ: 'IIT Kharagpur', spec: 'CHE', exp: 15, desig: 'Professor' },
  { name: 'Dr. Swati Saxena', inst: 'Aligarh Muslim University, Aligarh', deg: 'Ph.D.', field: 'Plant Taxonomy', univ: 'AMU Aligarh', spec: 'BOT', exp: 9, desig: 'Assistant Professor' },
  { name: 'Dr. Gaurav Kapoor', inst: 'Armed Forces Medical College, Pune', deg: 'M.D.', field: 'Endocrinology & Zoology', univ: 'AFMC Pune', spec: 'ZOO', exp: 10, desig: 'Associate Professor' },
  { name: 'Dr. Ashwini Kulkarni', inst: 'Fergusson College, Pune', deg: 'Ph.D.', field: 'Quantum & Modern Physics', univ: 'Pune University', spec: 'PHY', exp: 6, desig: 'Assistant Professor' },
  { name: 'Dr. Manoj Tripathi', inst: 'University of Allahabad, Prayagraj', deg: 'Ph.D.', field: 'Biomolecules & Polymers', univ: 'BHU Varanasi', spec: 'CHE', exp: 12, desig: 'Associate Professor' },
  { name: 'Dr. Pallavi Hegde', inst: 'Bangalore University, Bengaluru', deg: 'Ph.D.', field: 'Microbiology & Botany', univ: 'IISc Bengaluru', spec: 'BOT', exp: 11, desig: 'Associate Professor' },
  { name: 'Dr. Nitin Kulkarni', inst: 'Seth GS Medical College, Mumbai', deg: 'Ph.D.', field: 'Evolutionary Biology', univ: 'Mumbai University', spec: 'ZOO', exp: 9, desig: 'Assistant Professor' },
];

const NEET_TOPICS: Record<string, string[]> = {
  PHY: [
    'Kinematics & Laws of Motion',
    'Work, Energy & Rotational Mechanics',
    'Thermodynamics & Kinetic Theory',
    'Electrostatics & Current Electricity',
    'Magnetism & Electromagnetic Induction',
    'Optics & Modern Physics',
  ],
  CHE: [
    'Atomic Structure & Chemical Bonding',
    'Chemical Thermodynamics & Equilibrium',
    'Electrochemistry & Chemical Kinetics',
    'Coordination Compounds & d-Block Elements',
    'Organic Reaction Mechanisms & Hydrocarbons',
    'Biomolecules & Carbonyl Compounds',
  ],
  BOT: [
    'Cell: The Unit of Life & Cell Division',
    'Plant Kingdom & Morphology',
    'Photosynthesis & Plant Respiration',
    'Plant Growth & Mineral Nutrition',
    'Principles of Inheritance & Variation',
    'Ecology & Biodiversity Conservation',
  ],
  ZOO: [
    'Animal Kingdom & Structural Organisation',
    'Human Digestion, Breathing & Circulation',
    'Neural Control & Chemical Coordination',
    'Human Reproduction & Reproductive Health',
    'Molecular Basis of Inheritance',
    'Human Health, Disease & Biotechnology',
  ],
};

const NEET_CORPUS_QUESTIONS = [
  {
    sourceExam: 'NEET-UG', year: 2024, questionNo: 'Q1', subject: 'Physics', topic: 'Kinematics & Laws of Motion',
    stem: 'A particle starts from rest with uniform acceleration 2 m/s^2. What is its velocity after 5 s and the distance travelled during this interval?',
    options: ['10 m/s, 25 m', '5 m/s, 25 m', '10 m/s, 50 m', '20 m/s, 25 m'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2024, questionNo: 'Q2', subject: 'Physics', topic: 'Electrostatics & Current Electricity',
    stem: 'Two point charges +4 uC and -2 uC are separated by a distance of 1 m in air. At what point on the line joining them is the electric potential zero?',
    options: ['2/3 m from +4 uC', '1/3 m from +4 uC', '1/2 m from +4 uC', '3/4 m from +4 uC'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2023, questionNo: 'Q3', subject: 'Physics', topic: 'Optics & Modern Physics',
    stem: 'The de Broglie wavelength of an electron accelerated through a potential difference of 100 V is approximately:',
    options: ['1.227 A', '12.27 A', '0.1227 A', '2.45 A'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2024, questionNo: 'Q4', subject: 'Chemistry', topic: 'Atomic Structure & Chemical Bonding',
    stem: 'Which of the following molecules has a trigonal planar geometry with sp2 hybridization of the central atom?',
    options: ['BF3', 'NH3', 'PCl3', 'SF4'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2023, questionNo: 'Q5', subject: 'Chemistry', topic: 'Chemical Thermodynamics & Equilibrium',
    stem: 'For a reversible reaction at equilibrium, if the standard Gibbs free energy change (Delta G^0) is negative, then the equilibrium constant K satisfies:',
    options: ['K > 1', 'K < 1', 'K = 1', 'K = 0'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2022, questionNo: 'Q6', subject: 'Chemistry', topic: 'Coordination Compounds & d-Block Elements',
    stem: 'What is the IUPAC name of the coordination complex [Co(NH3)5Cl]Cl2?',
    options: ['Pentaamminechloridocobalt(III) chloride', 'Pentaamminechlorocobalt(II) chloride', 'Chloropentaamminecobalt(III) dichloride', 'Pentaamminecobalt(III) trichloride'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2024, questionNo: 'Q7', subject: 'Botany', topic: 'Photosynthesis & Plant Respiration',
    stem: 'In C4 plants, the primary CO2 acceptor in mesophyll cells is:',
    options: ['Phosphoenolpyruvate (PEP)', 'Ribulose-1,5-bisphosphate (RuBP)', 'Oxaloacetic acid (OAA)', '3-Phosphoglyceric acid (3-PGA)'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2023, questionNo: 'Q8', subject: 'Botany', topic: 'Cell: The Unit of Life & Cell Division',
    stem: 'During meiosis I, crossing over between non-sister chromatids of homologous chromosomes occurs at which stage of prophase I?',
    options: ['Pachytene', 'Zygotene', 'Diplotene', 'Leptotene'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2024, questionNo: 'Q9', subject: 'Zoology', topic: 'Human Digestion, Breathing & Circulation',
    stem: 'Which valve guards the opening between the left atrium and the left ventricle of the human heart?',
    options: ['Bicuspid (Mitral) valve', 'Tricuspid valve', 'Semilunar valve', 'Eustachian valve'], correctAnswer: 'A',
  },
  {
    sourceExam: 'NEET-UG', year: 2023, questionNo: 'Q10', subject: 'Zoology', topic: 'Molecular Basis of Inheritance',
    stem: 'In the lac operon of Escherichia coli, which molecule acts as the inducer that binds to the repressor protein?',
    options: ['Allolactose', 'Glucose', 'Galactose', 'Tryptophan'], correctAnswer: 'A',
  },
];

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
  const adminNames = ['Dr. Arvind Menon', 'Prof. Seema Kulkarni', 'Dr. R. K. Narayanan'];
  const admins = [];
  for (let i = 1; i <= 3; i++) {
    const email = i === 1 ? 'admin@examvault.local' : `admin${i}@examvault.local`;
    const u = await prisma.user.upsert({
      where: { email },
      update: { isActive: true, name: adminNames[i - 1], mfaEnabled: true, mustSetupMfa: false },
      create: {
        email,
        name: adminNames[i - 1],
        passwordHash: adminPw,
        role: 'ADMIN',
        mfaEnabled: true,
        mustSetupMfa: false,
        isActive: true,
      },
    });
    admins.push(u);
  }

  // 1 Auditor
  await prisma.user.upsert({
    where: { email: 'auditor@examvault.local' },
    update: { isActive: true, name: 'Justice (Retd.) M. S. Rao', mfaEnabled: true, mustSetupMfa: false },
    create: {
      email: 'auditor@examvault.local',
      name: 'Justice (Retd.) M. S. Rao',
      passwordHash: audPw,
      role: 'AUDITOR',
      mfaEnabled: true,
      mustSetupMfa: false,
      isActive: true,
    },
  });

  // 2. Exam (NEET-UG 2026)
  const exam = await prisma.exam.create({
    data: {
      name: 'NEET-UG 2026 Examination',
      description: 'National Eligibility cum Entrance Test (180-question, 4-section medical entrance examination).',
      aiIntakeStatus: 'NOT_CALIBRATED',
      isActive: true,
    },
  });

  // 3. 4 Sections & 6 NEET topics each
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
    const topicNames = NEET_TOPICS[spec.code] || [];
    for (let t = 0; t < topicNames.length; t++) {
      const top = await prisma.topic.create({
        data: { subjectId: sub.id, name: topicNames[t], isActive: true },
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

  // 6. Seed Blueprint (NEET-UG 2026)
  const bpContent = {
    examId: exam.id,
    name: 'NEET-UG 2026 Blueprint (4x45 = 180)',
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

  // 7. 28 Verified Examiners with realistic academic profiles
  const examiners = [];
  const now = new Date();
  const validTo = new Date(now.getTime() + 180 * 86400_000);
  const subjectByCode = new Map(subjects.map((s) => [s.code, s]));

  for (let i = 1; i <= 28; i++) {
    const email = `examiner${i}@examvault.local`;
    const profSpec = REALISTIC_EXAMINERS[i - 1];
    const u = await prisma.user.upsert({
      where: { email },
      update: { isActive: true, name: profSpec.name, mfaEnabled: true, mustSetupMfa: false },
      create: {
        email,
        name: profSpec.name,
        passwordHash: examPw,
        role: 'EXAMINER',
        mfaEnabled: true,
        mustSetupMfa: false,
        isActive: true,
      },
    });
    await prisma.examinerProfile.upsert({
      where: { userId: u.id },
      update: {
        fullName: profSpec.name,
        institution: profSpec.inst,
        designation: profSpec.desig,
        highestDegree: profSpec.deg,
        highestField: profSpec.field,
        highestInstitution: profSpec.univ,
        yearsExperience: profSpec.exp,
        subjectsOfExpertise: [profSpec.spec],
        status: 'VERIFIED',
      },
      create: {
        userId: u.id,
        fullName: profSpec.name,
        email,
        phone: `+91-98100${String(10000 + i).slice(1)}`,
        institution: profSpec.inst,
        designation: profSpec.desig,
        highestDegree: profSpec.deg,
        highestField: profSpec.field,
        highestInstitution: profSpec.univ,
        highestYear: 2016 + (i % 5),
        yearsExperience: profSpec.exp,
        subjectsOfExpertise: [profSpec.spec],
        coachingAffiliation: false,
        status: 'VERIFIED',
        verifiedById: admins[0].id,
        verifiedAt: now,
        emailVerifiedAt: now,
      },
    });

    // Clear stale subject expertise and map each examiner to their active specialization subject
    await prisma.userSubjectExpertise.deleteMany({ where: { userId: u.id } });
    const specSub = subjectByCode.get(profSpec.spec);
    if (specSub) {
      await prisma.userSubjectExpertise.create({
        data: { userId: u.id, subjectId: specSub.id },
      });
    }

    for (const s of subjects) {
      await prisma.examinerAssignment.upsert({
        where: { examId_subjectId_examinerId: { examId: exam.id, subjectId: s.id, examinerId: u.id } },
        update: { status: 'ACTIVE', validFrom: new Date(now.getTime() - 3600_000), validTo },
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

  // 8. Sample applicants in each registration state (realistic profiles)
  const sampleApplicants = [
    {
      status: 'EMAIL_UNVERIFIED' as const,
      name: 'Dr. Kavita Nair',
      inst: 'Fergusson College, Pune',
      desig: 'Assistant Professor',
      deg: 'Ph.D.',
      field: 'Organic Chemistry',
      univ: 'Pune University',
      exp: 6,
      subjects: ['CHE'],
      coaching: false,
      coachingDetails: null,
      rejectionReason: null,
    },
    {
      status: 'SUBMITTED' as const,
      name: 'Prof. Rohan Deshmukh',
      inst: 'Ramjas College, University of Delhi',
      desig: 'Associate Professor',
      deg: 'M.Sc., Ph.D.',
      field: 'Botany',
      univ: 'University of Delhi',
      exp: 9,
      subjects: ['BOT'],
      coaching: false,
      coachingDetails: null,
      rejectionReason: null,
    },
    {
      status: 'REJECTED' as const,
      name: 'Dr. Deepak Joshi',
      inst: 'Apex Medical Academy, Kota',
      desig: 'Senior Faculty',
      deg: 'M.Sc.',
      field: 'Physics',
      univ: 'Rajasthan University',
      exp: 4,
      subjects: ['PHY'],
      coaching: true,
      coachingDetails: 'Active coaching-institute faculty member (conflict of interest)',
      rejectionReason: 'Active coaching-institute affiliation conflict',
    },
  ];

  for (const app of sampleApplicants) {
    const email = `applicant.${app.status.toLowerCase()}@examvault.local`;
    const u = await prisma.user.upsert({
      where: { email },
      update: { name: app.name, mfaEnabled: true, mustSetupMfa: false },
      create: {
        email,
        name: app.name,
        passwordHash: examPw,
        role: 'EXAMINER',
        mfaEnabled: true,
        mustSetupMfa: false,
        isActive: true,
      },
    });
    await prisma.examinerProfile.upsert({
      where: { userId: u.id },
      update: {
        fullName: app.name,
        institution: app.inst,
        designation: app.desig,
        highestDegree: app.deg,
        highestField: app.field,
        highestInstitution: app.univ,
        yearsExperience: app.exp,
        subjectsOfExpertise: app.subjects,
        coachingAffiliation: app.coaching,
        coachingDetails: app.coachingDetails,
        status: app.status,
        rejectionReason: app.rejectionReason,
      },
      create: {
        userId: u.id,
        fullName: app.name,
        email,
        phone: '+91-9820099999',
        institution: app.inst,
        designation: app.desig,
        highestDegree: app.deg,
        highestField: app.field,
        highestInstitution: app.univ,
        highestYear: 2019,
        yearsExperience: app.exp,
        subjectsOfExpertise: app.subjects,
        coachingAffiliation: app.coaching,
        coachingDetails: app.coachingDetails,
        status: app.status,
        rejectionReason: app.rejectionReason,
      },
    });
  }

  // 9. Bank of 480 APPROVED questions per section (round-robin across 28 examiners -> max 18 <= 22)
  const dummyEnc = Buffer.from('encrypted-neet-question-payload');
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

  // 10. Previous-year NEET corpus
  const corpus = await prisma.paperCorpus.create({
    data: {
      name: 'NEET-UG Reference Corpus (2022–2024)',
      sourceLabel: 'NEET-UG-PYQ-2022-2024',
      licenceNote: 'Official NEET-UG reference question bank',
      importedById: admins[0].id,
      status: 'ACTIVE',
      indexStatus: 'READY',
      questionCount: NEET_CORPUS_QUESTIONS.length,
    },
  });
  for (const q of NEET_CORPUS_QUESTIONS) {
    const stemHash = crypto.createHash('sha256').update(q.stem).digest('hex');
    await prisma.paperCorpusQuestion.create({
      data: {
        corpusId: corpus.id,
        sourceExam: q.sourceExam,
        year: q.year,
        questionNo: q.questionNo,
        language: 'en',
        questionType: 'MCQ_SINGLE',
        stem: q.stem,
        options: q.options,
        subject: q.subject,
        topic: q.topic,
        correctAnswer: q.correctAnswer,
        stemHash,
        combinedHash: stemHash,
        maskedHash: stemHash,
      },
    });
  }

  console.log('Seed complete: 3 admins, 28 verified examiners, 4x480=1920 approved NEET questions, and 10 reference corpus items.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
