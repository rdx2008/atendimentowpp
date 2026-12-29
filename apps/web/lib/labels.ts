import type { BadgeTone } from '@/components/ui/badge';

export const CONNECTION_LABELS: Record<string, { label: string; tone: BadgeTone }> = {
  PENDING: { label: 'Pendente', tone: 'neutral' },
  QR_REQUIRED: { label: 'Aguardando QR Code', tone: 'warning' },
  CONNECTING: { label: 'Conectando', tone: 'info' },
  CONNECTED: { label: 'Conectado', tone: 'success' },
  DISCONNECTED: { label: 'Desconectado', tone: 'neutral' },
  ERROR: { label: 'Erro', tone: 'danger' },
};

export const PROVIDER_LABELS: Record<string, string> = {
  CLOUD_API: 'Cloud API (oficial)',
  EVOLUTION: 'QR Code (Evolution)',
};

export const ATTRIBUTION_LABELS: Record<string, { label: string; tone: BadgeTone }> = {
  CONFIRMED: { label: 'Confirmada', tone: 'success' },
  PARTIAL: { label: 'Parcial', tone: 'warning' },
  UNKNOWN: { label: 'Desconhecida', tone: 'neutral' },
};

export const ATTRIBUTION_TYPE_LABELS: Record<string, string> = {
  FIRST_TOUCH: 'Primeiro toque',
  LAST_NON_DIRECT: 'Último não direto',
  CONVERSION_SESSION: 'Sessão da conversão',
  DECLARED: 'Declarada',
  CTWA: 'Click-to-WhatsApp',
};

export const LEAD_STATUS_TONES: Record<string, BadgeTone> = {
  NEW: 'info',
  IN_PROGRESS: 'primary',
  QUALIFIED: 'purple',
  QUOTE_SENT: 'warning',
  WON: 'success',
  LOST: 'danger',
};

export const CONVERSATION_STATUS_LABELS: Record<string, { label: string; tone: BadgeTone }> = {
  OPEN: { label: 'Aberta', tone: 'success' },
  PENDING: { label: 'Pendente', tone: 'warning' },
  CLOSED: { label: 'Encerrada', tone: 'neutral' },
};

export const DELIVERY_STATE_LABELS: Record<string, { label: string; tone: BadgeTone }> = {
  PENDING: { label: 'Pendente', tone: 'neutral' },
  SENT: { label: 'Enviado', tone: 'info' },
  ACCEPTED: { label: 'Aceito', tone: 'success' },
  REJECTED: { label: 'Rejeitado', tone: 'danger' },
  FAILED: { label: 'Falhou', tone: 'danger' },
  SKIPPED: { label: 'Ignorado', tone: 'neutral' },
};

export const INTERNAL_EVENT_LABELS: Record<string, string> = {
  whatsapp_click: 'Clique no WhatsApp',
  lead_created: 'Lead criado',
  whatsapp_message_received: 'Mensagem recebida',
  lead_qualified: 'Lead qualificado',
  quote_sent: 'Orçamento enviado',
  sale_completed: 'Venda concluída',
  lead_lost: 'Lead perdido',
};

export const PLATFORM_LABELS: Record<string, string> = {
  GOOGLE_ADS: 'Google Ads',
  META_ADS: 'Meta Ads',
  GA4: 'Google Analytics 4',
  META_CAPI: 'Meta Conversions API',
  GOOGLE_ADS_CONVERSIONS: 'Google Ads (conversões)',
};

export const HEALTH_LABELS: Record<string, { label: string; tone: BadgeTone }> = {
  OK: { label: 'OK', tone: 'success' },
  WARNING: { label: 'Atenção', tone: 'warning' },
  ERROR: { label: 'Erro', tone: 'danger' },
  NOT_CONFIGURED: { label: 'Não configurado', tone: 'neutral' },
};

export const ROLE_LABELS: Record<string, string> = {
  OWNER: 'Proprietário',
  ADMIN: 'Administrador',
  MANAGER: 'Gestor',
  AGENT: 'Atendente',
  VIEWER: 'Visualizador',
};

export const CONSENT_MODE_LABELS: Record<string, string> = {
  DISABLED: 'Desativado (rastreia sempre)',
  OPTIONAL: 'Opcional (respeita recusa)',
  REQUIRED: 'Obrigatório (só após aceite)',
};
