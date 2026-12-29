import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { ENV, loadEnv } from '../config/env';
import { AuditService } from './audit.service';
import { CustomDomainService } from './custom-domain.service';
import { DbService } from './db.service';
import { LimitsService } from './limits.service';
import { QueueService } from './queue.service';
import { RealtimeService } from './realtime.service';
import { RedisService } from './redis.service';
import { SecretsService } from './secrets.service';
import { StorageService } from './storage.service';

@Global()
@Module({
  imports: [JwtModule.register({})],
  providers: [
    { provide: ENV, useFactory: loadEnv },
    DbService,
    RedisService,
    QueueService,
    SecretsService,
    AuditService,
    StorageService,
    LimitsService,
    RealtimeService,
    CustomDomainService,
  ],
  exports: [ENV, JwtModule, DbService, RedisService, QueueService, SecretsService, AuditService, StorageService, LimitsService, RealtimeService, CustomDomainService],
})
export class CommonModule {}
