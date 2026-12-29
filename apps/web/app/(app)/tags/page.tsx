'use client';

import * as React from 'react';
import useSWR from 'swr';
import { RefreshCw, Tags } from 'lucide-react';
import { api, errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { HEALTH_LABELS, PLATFORM_LABELS } from '@/lib/labels';
import type { Website } from '@/lib/types';
import { Alert, Badge, Button, Card, EmptyState, PageHeader, Table, TableMessage, TBody, TD, TH, THead, TR } from '@/components/ui';
import { useToast } from '@/components/ui/toast';

interface HealthRow {
  id: string;
  website_id: string | null;
  integration_type: string;
  integration_id: string | null;
  check_type: string;
  status: 'OK' | 'WARNING' | 'ERROR' | 'NOT_CONFIGURED';
  message: string | null;
  details_json: unknown;
  checked_at: string;
}

const TYPE_LABELS: Record<string, string> = {
  TRACKER: 'Script de rastreamento',
  WEBSITE: 'Site',
  WHATSAPP: 'WhatsApp',
  ...PLATFORM_LABELS,
};

export default function TagsPage() {
  const toast = useToast();
  const { data, error, isLoading, mutate } = useSWR<HealthRow[]>('/tag-health');
  const { data: websites } = useSWR<Website[]>('/websites');
  const siteName = React.useMemo(() => new Map((websites || []).map((w) => [w.id, w.name])), [websites]);
  const [running, setRunning] = React.useState(false);

  async function run() {
    setRunning(true);
    try {
      await api.post('/tag-health/run');
      toast.success('Verificação iniciada', 'Os resultados serão atualizados em alguns instantes.');
      setTimeout(() => void mutate(), 8000);
    } catch (err) {
      toast.error('Não foi possível iniciar a verificação', errorMessage(err));
    } finally {
      setRunning(false);
    }
  }

  const counts = (data || []).reduce<Record<string, number>>((a, r) => ({ ...a, [r.status]: (a[r.status] || 0) + 1 }), {});

  return (
    <div>
      <PageHeader
        title="Saúde das tags"
        description="Monitoramento do script de rastreamento, integrações e destinos de conversão."
        actions={
          <Button onClick={() => void run()} loading={running}>
            <RefreshCw className="h-4 w-4" /> Verificar agora
          </Button>
        }
      />
      {error && <Alert tone="danger" className="mb-4">{errorMessage(error)}</Alert>}
      {data && data.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {(['OK', 'WARNING', 'ERROR', 'NOT_CONFIGURED'] as const).map((s) => (
            <Badge key={s} tone={HEALTH_LABELS[s].tone}>
              {HEALTH_LABELS[s].label}: {counts[s] || 0}
            </Badge>
          ))}
        </div>
      )}
      <Card>
        <Table>
          <THead>
            <tr>
              <TH>Status</TH>
              <TH>Componente</TH>
              <TH>Verificação</TH>
              <TH>Mensagem</TH>
              <TH>Verificado em</TH>
            </tr>
          </THead>
          <TBody>
            {isLoading && <TableMessage colSpan={5}>Carregando...</TableMessage>}
            {data?.length === 0 && (
              <tr>
                <td colSpan={5}>
                  <EmptyState icon={Tags} title="Nenhuma verificação registrada" description="Clique em “Verificar agora” para executar a primeira verificação." />
                </td>
              </tr>
            )}
            {data?.map((r) => (
              <TR key={r.id}>
                <TD>
                  <Badge tone={HEALTH_LABELS[r.status]?.tone}>{HEALTH_LABELS[r.status]?.label ?? r.status}</Badge>
                </TD>
                <TD>
                  <p className="font-medium">{TYPE_LABELS[r.integration_type] ?? r.integration_type}</p>
                  {r.website_id && <p className="text-xs text-muted-foreground">{siteName.get(r.website_id) ?? 'Site'}</p>}
                </TD>
                <TD className="text-muted-foreground">{r.check_type}</TD>
                <TD className="max-w-[420px] text-sm break-words">{r.message || '—'}</TD>
                <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(r.checked_at)}</TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </Card>
    </div>
  );
}
