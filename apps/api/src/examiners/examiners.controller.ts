import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request, Response } from 'express';
import { Public, Roles, SkipCsrf, SkipMfa } from '../auth/auth.guard';
import {
  ApproveSelectionSchema,
  DEFAULT_MAX_DOCUMENT_BYTES,
  ExaminersService,
  ProposeSelectionSchema,
  UpdateAssignmentStatusSchema,
  VerifyExaminerSchema,
} from './examiners.service';

@ApiTags('Examiners')
@Controller('examiners')
export class ExaminersController {
  constructor(private readonly examiners: ExaminersService) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Public examiner self-registration (creates EXAMINER applicant only)' })
  async register(@Body() body: any, @Req() req: Request) {
    const ip = req.ip || (req.headers['x-forwarded-for'] as string) || undefined;
    return this.examiners.register(body, ip);
  }

  @Public()
  @Post('verify-email')
  @ApiOperation({ summary: 'Verify applicant email with single-use expiring token' })
  async verifyEmail(@Body('token') token: string) {
    const data = await this.examiners.verifyEmail(token);
    return { success: true, data };
  }

  @Public()
  @Post('register-documents/:profileId/:docType')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: DEFAULT_MAX_DOCUMENT_BYTES },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload qualification or experience PDF during registration' })
  async uploadRegistrationDocument(
    @Param('profileId') profileId: string,
    @Param('docType') docType: 'QUALIFICATION_PROOF' | 'EXPERIENCE_PROOF' | 'IDENTITY_PROOF',
    @UploadedFile() file: { originalname: string; buffer: Buffer; size: number },
    @Query('token') queryToken?: string,
    @Req() req?: Request,
  ) {
    if (!file) throw new BadRequestException('File is required');
    const token = queryToken || (req?.headers['x-upload-token'] as string) || '';
    const data = await this.examiners.uploadDocumentWithRegistrationToken(profileId, docType, file, token);
    return { success: true, data };
  }

  @Get('me/status')
  @Roles('EXAMINER')
  @SkipMfa()
  @ApiOperation({ summary: 'Get current examiner registration/verification status' })
  async getMyStatus(@Req() req: Request) {
    const data = await this.examiners.getMyStatus(req.userId!);
    return { success: true, data };
  }

  @Post('me/documents/:docType')
  @Roles('EXAMINER')
  @SkipMfa()
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: DEFAULT_MAX_DOCUMENT_BYTES },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload qualification or identity proof (PDF/JPEG/PNG, max 5MB)' })
  async uploadDocument(
    @Param('docType') docType: 'QUALIFICATION_PROOF' | 'EXPERIENCE_PROOF' | 'IDENTITY_PROOF',
    @UploadedFile() file: { originalname: string; buffer: Buffer; size: number },
    @Req() req: Request,
  ) {
    if (!file) throw new BadRequestException('File is required');
    const data = await this.examiners.uploadDocument(req.userId!, docType, file);
    return { success: true, data };
  }

  @Get('me/assignments')
  @Roles('EXAMINER')
  @ApiOperation({ summary: 'List current examiner assignments' })
  async getMyAssignments(@Req() req: Request) {
    const data = await this.examiners.listAssignments({ examinerId: req.userId! });
    return { success: true, data };
  }

  // ── Admin Endpoints ───────────────────────────────────────────────

  @Get('profiles')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'List examiner profiles with filters (ADMIN only)' })
  async listProfiles(
    @Query('status') status?: string,
    @Query('subject') subject?: string,
    @Query('minYearsExperience') minYearsExperience?: string,
    @Query('qualification') qualification?: string,
    @Query('coachingAffiliation') coachingAffiliation?: string,
  ) {
    const data = await this.examiners.listProfiles({
      status: status || undefined,
      subject: subject || undefined,
      minYearsExperience: minYearsExperience ? Number(minYearsExperience) : undefined,
      qualification: qualification || undefined,
      coachingAffiliation:
        coachingAffiliation === 'true'
          ? true
          : coachingAffiliation === 'false'
          ? false
          : undefined,
    });
    return { success: true, data };
  }

  @Post('profiles/:id/verify')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Verify or reject an examiner applicant with mandatory reason (ADMIN only)' })
  async verifyOrReject(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: Request,
  ) {
    const parsed = VerifyExaminerSchema.parse(body);
    const data = await this.examiners.verifyOrRejectApplicant(
      id,
      parsed.decision,
      parsed.reason,
      req.userId!,
    );
    return { success: true, data };
  }

  @Get('documents/:docId/token')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Mint short-lived access token for an examiner document (ADMIN only)' })
  async mintDocToken(@Param('docId') docId: string, @Req() req: Request) {
    const data = await this.examiners.createDocumentAccessToken(docId, req.userRole!);
    return { success: true, data };
  }

  @Get('documents/:docId/download')
  @Roles('ADMIN')
  @SkipCsrf()
  @ApiOperation({ summary: 'Download encrypted examiner document using short-lived token (ADMIN only, audited)' })
  async downloadDoc(
    @Param('docId') docId: string,
    @Query('token') token: string,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const doc = await this.examiners.downloadDocumentWithToken(docId, token, req.userId!);
    res.setHeader('Content-Type', doc.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${doc.filename.replace(/"/g, '')}"`);
    res.send(doc.buffer);
  }

  @Post('documents/cleanup-rejected')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Run retention cleanup for rejected applicants documents (ADMIN only)' })
  async cleanupRejected(@Req() req: Request) {
    const data = await this.examiners.cleanupRejectedDocuments(req.userId!);
    return { success: true, data };
  }

  @Post('assignments/propose')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Propose examiner selection for an exam and subject (two-admin when enabled)' })
  async proposeSelection(@Body() body: any, @Req() req: Request) {
    const parsed = ProposeSelectionSchema.parse(body);
    const data = await this.examiners.proposeSelection(parsed, req.userId!);
    return { success: true, data };
  }

  @Post('assignments/proposals/:id/approve')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Approve or reject an examiner selection proposal (second ADMIN)' })
  async approveProposal(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: Request,
  ) {
    const parsed = ApproveSelectionSchema.parse(body);
    const data = await this.examiners.approveSelectionProposal(id, parsed, req.userId!);
    return { success: true, data };
  }

  @Get('assignments')
  @Roles('ADMIN', 'AUDITOR')
  @ApiOperation({ summary: 'List examiner assignments' })
  async listAssignments(
    @Query('examId') examId?: string,
    @Query('subjectId') subjectId?: string,
  ) {
    const data = await this.examiners.listAssignments({ examId, subjectId });
    return { success: true, data };
  }

  @Get('assignments/proposals')
  @Roles('ADMIN', 'AUDITOR')
  @ApiOperation({ summary: 'List examiner selection proposals' })
  async listProposals(@Query('examId') examId?: string) {
    const data = await this.examiners.listSelectionProposals(examId);
    return { success: true, data };
  }

  @Patch('assignments/:id/status')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Suspend, end, or reactivate an examiner assignment' })
  async updateAssignmentStatus(
    @Param('id') id: string,
    @Body() body: any,
    @Req() req: Request,
  ) {
    const parsed = UpdateAssignmentStatusSchema.parse(body);
    const data = await this.examiners.updateAssignmentStatus(
      id,
      parsed.status,
      req.userId!,
      parsed.reason,
    );
    return { success: true, data };
  }

  @Post('quarantine/propose')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Propose quarantine or unquarantine of an examiner (ADMIN 1)' })
  async proposeQuarantine(
    @Body() body: { examinerId: string; action: 'QUARANTINE' | 'UNQUARANTINE'; reason: string },
    @Req() req: Request,
  ) {
    const data = await this.examiners.proposeQuarantine(
      body.examinerId,
      body.action,
      body.reason,
      req.userId!,
    );
    return { success: true, data };
  }

  @Post('quarantine/:id/approve')
  @Roles('ADMIN')
  @ApiOperation({ summary: 'Approve or reject quarantine proposal (ADMIN 2)' })
  async approveQuarantine(
    @Param('id') id: string,
    @Body() body: { decision: 'APPROVE' | 'REJECT' },
    @Req() req: Request,
  ) {
    const data = await this.examiners.approveQuarantine(id, body.decision, req.userId!);
    return { success: true, data };
  }

  @Get('quarantine')
  @Roles('ADMIN', 'AUDITOR')
  @ApiOperation({ summary: 'List quarantine records' })
  async listQuarantine(@Query('examinerId') examinerId?: string) {
    const data = await this.examiners.listQuarantineRecords(examinerId);
    return { success: true, data };
  }
}
