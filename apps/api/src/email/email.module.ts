import { Global, Module } from '@nestjs/common';
import { AuthTokensService } from './auth-tokens.service';
import { EmailController } from './email.controller';
import { EmailService } from './email.service';
import { TenantNotificationsController } from './notifications.controller';

/** E-mail transacional (enfileiramento) e tokens de redefinição de senha/convite. */
@Global()
@Module({
  controllers: [EmailController, TenantNotificationsController],
  providers: [EmailService, AuthTokensService],
  exports: [EmailService, AuthTokensService],
})
export class EmailModule {}
