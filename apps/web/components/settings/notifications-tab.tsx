'use client';

import * as React from 'react';
import useSWR from 'swr';
import { BellRing, Mail, Send } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import type { EmailStatus, TenantNotifications } from '@/lib/types';
import { Alert, Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Checkbox, PageLoader } from '@/components/ui';
import { useToast } from '@/components/ui/toast';

const SMTP_DISABLED = 'Envio de e-mail não configurado (defina SMTP_HOST no Coolify).';

function EmailStatusCard({ status }: { status: EmailStatus }) {
  const { me, can } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = React.useState(false);
  const canTest = !!me?.user.isSuperAdmin || (!!me?.activeTenant && can('tenant.manage'));

  async function sendTest() {
    setBusy(true);
    try {
      const r = await api.post<{ queued: boolean; to: string }>('/email/test');
      toast.success(`E-mail de teste enviado para ${r?.to ?? me?.user.email ?? 'você'}`, 'Pode levar alguns instantes para chegar. Confira também a caixa de spam.');
    } catch (err) {
      toast.error('Não foi possível enviar o e-mail de teste', errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0 flex-1">
          <CardTitle className="flex items-center gap-2">
            <Mail className="h-4 w-4" /> Envio de e-mail
          </CardTitle>
          <CardDescription>Usado para convites de usuários, recuperação de senha e alertas.</CardDescription>
        </div>
        <Badge tone={status.enabled ? 'success' : 'neutral'}>{status.enabled ? 'Configurado' : 'Não configurado'}</Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {status.enabled ? (
          status.from && (
            <p className="text-sm text-muted-foreground">
              Remetente: <span className="font-mono text-foreground">{status.from}</span>
            </p>
          )
        ) : (
          <Alert tone="warning">{SMTP_DISABLED}</Alert>
        )}
        {canTest && (
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" onClick={() => void sendTest()} loading={busy} disabled={!status.enabled}>
              <Send className="h-4 w-4" /> Enviar e-mail de teste
            </Button>
            <p className="text-xs text-muted-foreground">O teste é enviado para {me?.user.email}.</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AlertsCard({ emailEnabled }: { emailEnabled: boolean }) {
  const { can } = useAuth();
  const toast = useToast();
  const manage = can('tenant.manage');
  const { data, error, mutate } = useSWR<TenantNotifications>('/tenant/notifications');
  const [busy, setBusy] = React.useState(false);

  async function toggle(emailAlerts: boolean) {
    setBusy(true);
    try {
      const r = await api.patch<TenantNotifications>('/tenant/notifications', { emailAlerts });
      await mutate(r, { revalidate: false });
      toast.success(emailAlerts ? 'Alertas por e-mail ativados' : 'Alertas por e-mail desativados');
    } catch (err) {
      toast.error('Não foi possível salvar', errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <div className="min-w-0 flex-1">
          <CardTitle className="flex items-center gap-2">
            <BellRing className="h-4 w-4" /> Alertas por e-mail
          </CardTitle>
          <CardDescription>
            Proprietários e administradores recebem um e-mail quando o monitoramento encontra falhas ou quando conversões são rejeitadas. O mesmo problema gera no
            máximo um aviso a cada 6 horas.
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {error && <Alert tone="danger">{errorMessage(error)}</Alert>}
        {!data && !error && <PageLoader />}
        {data && (
          <>
            <Checkbox
              label="Receber alertas de monitoramento por e-mail"
              checked={data.emailAlerts}
              disabled={!manage || busy}
              onChange={(e) => void toggle(e.target.checked)}
            />
            {!manage && <p className="text-xs text-muted-foreground">Somente proprietários e administradores podem alterar esta opção.</p>}
            {!(data.emailEnabled && emailEnabled) && data.emailAlerts && (
              <p className="text-xs text-muted-foreground">Os alertas começam a ser enviados assim que o envio de e-mail for configurado.</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function NotificationsTab() {
  const { me } = useAuth();
  const { data: status, error } = useSWR<EmailStatus>('/email/status');

  if (error) return <Alert tone="danger">{errorMessage(error)}</Alert>;
  if (!status) return <PageLoader />;

  return (
    <div className="flex flex-col gap-6">
      <EmailStatusCard status={status} />
      {me?.activeTenant && <AlertsCard emailEnabled={status.enabled} />}
    </div>
  );
}
