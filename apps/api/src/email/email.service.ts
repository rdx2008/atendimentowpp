import { Inject, Injectable } from '@nestjs/common';
import { QUEUES, type EmailJob } from '@lead/shared';
import { ENV, Env } from '../config/env';
import { CustomDomainService } from '../common/custom-domain.service';
import { QueueService } from '../common/queue.service';

/**
 * E-mails transacionais: a API só enfileira (fila `emails`); o worker monta o conteúdo e envia via SMTP.
 * O envio fica ligado somente quando SMTP_HOST está definido.
 */
@Injectable()
export class EmailService {
  constructor(
    private readonly queues: QueueService,
    private readonly domains: CustomDomainService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  get enabled(): boolean {
    return !!this.env.SMTP_HOST;
  }

  /** Remetente efetivo (exibido só para o Super Admin). */
  get from(): string | null {
    if (!this.enabled) return null;
    if (this.env.SMTP_FROM) return this.env.SMTP_FROM;
    return this.env.SMTP_USER ? `"${this.env.PLATFORM_NAME}" <${this.env.SMTP_USER}>` : null;
  }

  enqueue(job: EmailJob) {
    return this.queues.add(QUEUES.EMAILS, job.template, job, {
      attempts: 5,
      backoff: { type: 'exponential', delay: 30000 },
      // Sucesso: guarda só a contagem recente. Falha: apaga em 1 dia (os dados têm links com token).
      removeOnComplete: { count: 200, age: 3600 },
      removeOnFail: { age: 86400 },
    });
  }

  /**
   * Endereço do painel para os links do e-mail: o domínio próprio acessado, somente quando pertence à empresa
   * informada (`tenantId`); caso contrário, APP_URL. O host vem da requisição e não é confiável por si só.
   */
  async panelBaseUrl(host: string | null | undefined, tenantId: string | null | undefined): Promise<string> {
    if (!host || !tenantId) return this.env.APP_URL;
    const tenant = await this.domains.tenantForHost(host);
    return tenant?.id === tenantId ? `https://${host}` : this.env.APP_URL;
  }
}
