import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthModule } from './auth/auth.module';
import { BrandingPublicController, CustomDomainsAdminController, TenantBrandingController } from './branding/branding.controller';
import { AuthGuard } from './common/auth.guard';
import { CommonModule } from './common/common.module';
import { RateLimitGuard } from './common/rate-limit.guard';
import { ContactsController } from './contacts/contacts.controller';
import { ConversationsController } from './conversations/conversations.controller';
import { ConversationsService } from './conversations/conversations.service';
import { MessagesController } from './conversations/messages.controller';
import { EmailModule } from './email/email.module';
import { ConversionsController } from './conversions/conversions.controller';
import { ConversionsService } from './conversions/conversions.service';
import { HealthController } from './health/health.controller';
import { AdOAuthController } from './integrations/ad-oauth.controller';
import { IntegrationsController } from './integrations/integrations.controller';
import { LeadTagsController } from './leads/lead-tags.controller';
import { LeadsController } from './leads/leads.controller';
import { LeadsService } from './leads/leads.service';
import { RealtimeGateway } from './realtime/realtime.gateway';
import { ReportsController } from './reports/reports.controller';
import { ReportsService } from './reports/reports.service';
import { TenantsController } from './tenants/tenants.controller';
import { EventsController, TrackingPublicController } from './tracking/tracking.controller';
import { TrackingService } from './tracking/tracking.service';
import { UsersController } from './users/users.controller';
import { WebsitesController } from './websites/websites.controller';
import { WhatsappModule } from './whatsapp/whatsapp.module';

/** Monólito modular (seção 2.2): módulos independentes, um único deploy. */
@Module({
  imports: [CommonModule, EmailModule, AuthModule, WhatsappModule],
  controllers: [
    HealthController,
    TenantsController,
    UsersController,
    WebsitesController,
    TrackingPublicController,
    EventsController,
    ConversationsController,
    MessagesController,
    ContactsController,
    LeadsController,
    LeadTagsController,
    BrandingPublicController,
    TenantBrandingController,
    CustomDomainsAdminController,
    ConversionsController,
    IntegrationsController,
    AdOAuthController,
    ReportsController,
  ],
  providers: [
    // Ordem importa: autenticação antes do rate limit (que pode usar o usuário).
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    TrackingService,
    ConversationsService,
    ConversionsService,
    LeadsService,
    ReportsService,
    RealtimeGateway,
  ],
})
export class AppModule {}
