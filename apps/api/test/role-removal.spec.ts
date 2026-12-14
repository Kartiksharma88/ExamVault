import * as fs from 'fs';
import * as path from 'path';
import { CaslAbilityFactory } from '../src/auth/casl-ability.factory';

describe('Role removal (REVIEWER and MODERATOR)', () => {
  const apiSrcRoot = path.resolve(__dirname, '../src');
  const webSrcRoot = path.resolve(__dirname, '../../web/src');

  it('removed review, moderation, and conflicts backend modules', () => {
    expect(fs.existsSync(path.join(apiSrcRoot, 'review'))).toBe(false);
    expect(fs.existsSync(path.join(apiSrcRoot, 'moderation'))).toBe(false);
    expect(fs.existsSync(path.join(apiSrcRoot, 'conflicts'))).toBe(false);
  });

  it('removed ReviewerWorkspace and ModeratorConsole UI pages', () => {
    expect(fs.existsSync(path.join(webSrcRoot, 'pages/ReviewerWorkspace.tsx'))).toBe(false);
    expect(fs.existsSync(path.join(webSrcRoot, 'pages/ModeratorConsole.tsx'))).toBe(false);
  });

  it('AppModule does not reference ReviewModule, ModerationModule, or ConflictsModule', () => {
    const appModule = fs.readFileSync(path.join(apiSrcRoot, 'app.module.ts'), 'utf8');
    expect(appModule).not.toMatch(/ReviewModule|ModerationModule|ConflictsModule/);
  });

  it('CaslAbilityFactory denies all actions for legacy REVIEWER/MODERATOR roles', () => {
    const factory = new CaslAbilityFactory();
    for (const legacyRole of ['REVIEWER', 'MODERATOR']) {
      const ability = factory.createForUser({ id: 'u1', role: legacyRole as any });
      expect(ability.can('read', 'Paper')).toBe(false);
      expect(ability.can('read', 'AuditEvent')).toBe(false);
      expect(ability.can('read', 'Blueprint')).toBe(false);
    }
  });
});
