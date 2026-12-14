import { Module } from '@nestjs/common';
import { ExaminersController } from './examiners.controller';
import { ExaminersService } from './examiners.service';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { CryptoModule } from '../crypto/crypto.module';

@Module({
  imports: [AuditModule, AuthModule, CryptoModule],
  controllers: [ExaminersController],
  providers: [ExaminersService],
  exports: [ExaminersService],
})
export class ExaminersModule {}
