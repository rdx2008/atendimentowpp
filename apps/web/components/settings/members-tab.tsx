'use client';

import * as React from 'react';
import useSWR from 'swr';
import { MailPlus, Plus, ShieldCheck } from 'lucide-react';
import { createMemberSchema, MEMBER_ROLES, type MemberRole } from '@lead/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatDateTime } from '@/lib/format';
import { ROLE_LABELS } from '@/lib/labels';
import type { EmailStatus, Member } from '@/lib/types';
import { Alert, Badge, Button, Card, CardHeader, CardTitle, ConfirmDialog, Dialog, Field, Input, Select, Table, TableMessage, TBody, TD, TH, THead, TR } from '@/components/ui';
import { useToast } from '@/components/ui/toast';

const ROLE_HELP: Record<MemberRole, string> = {
  OWNER: 'Acesso total, inclusive outros proprietários.',
  ADMIN: 'Gerencia usuários, integrações, WhatsApp e sites.',
  MANAGER: 'Vê todas as conversas, transfere e gerencia equipes.',
  AGENT: 'Atende as próprias conversas e a fila.',
  VIEWER: 'Apenas visualiza leads e relatórios.',
};

interface AddMemberResult {
  invited?: boolean;
}

function AddMemberDialog({
  open,
  onClose,
  onCreated,
  allowOwner,
  emailEnabled,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (r: { invited: boolean; email: string }) => void;
  allowOwner: boolean;
  emailEnabled: boolean;
}) {
  const [form, setForm] = React.useState({ name: '', email: '', password: '', role: 'AGENT' as MemberRole });
  const [errors, setErrors] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open) {
      setForm({ name: '', email: '', password: '', role: 'AGENT' });
      setErrors({});
      setError(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const body = { name: form.name.trim(), email: form.email.trim(), role: form.role, ...(form.password ? { password: form.password } : {}) };
    const parsed = createMemberSchema.safeParse(body);
    if (!parsed.success) {
      const fe: Record<string, string> = {};
      for (const i of parsed.error.issues) fe[String(i.path[0])] = i.message;
      setErrors(fe);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<AddMemberResult>('/members', body);
      onCreated({ invited: !!r?.invited, email: parsed.data.email });
      onClose();
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiError) setErrors(err.fieldErrors());
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Adicionar usuário"
      description="Se o e-mail já tiver conta na plataforma, o usuário é apenas vinculado a esta empresa."
      footer={
        <>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="add-member" loading={busy}>
            Adicionar
          </Button>
        </>
      }
    >
      <form id="add-member" onSubmit={submit} className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Nome" error={errors.name}>
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus />
        </Field>
        <Field label="E-mail" error={errors.email}>
          <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        </Field>
        <Field
          label={emailEnabled ? 'Senha inicial (opcional)' : 'Senha inicial'}
          error={errors.password}
          hint={
            emailEnabled
              ? 'Deixe em branco para enviar um convite por e-mail. Se preencher: mínimo de 10 caracteres, com letras e números.'
              : 'Obrigatória para novos usuários. Mínimo de 10 caracteres, com letras e números.'
          }
        >
          <Input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        </Field>
        <Field label="Perfil" hint={ROLE_HELP[form.role]}>
          <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as MemberRole })}>
            {MEMBER_ROLES.filter((r) => allowOwner || r !== 'OWNER').map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
      </form>
    </Dialog>
  );
}

export function MembersTab() {
  const { me, can } = useAuth();
  const toast = useToast();
  const { data, error, isLoading, mutate } = useSWR<Member[]>('/members');
  const [addOpen, setAddOpen] = React.useState(false);
  const [removing, setRemoving] = React.useState<Member | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const manage = can('users.manage');
  const { data: emailStatus } = useSWR<EmailStatus>(manage ? '/email/status' : null);
  const emailEnabled = !!emailStatus?.enabled;
  const isOwner = me?.role === 'OWNER' || !!me?.user.isSuperAdmin;

  async function update(m: Member, body: Record<string, unknown>, ok: string) {
    setBusy(m.userId);
    try {
      await api.patch(`/members/${m.userId}`, body);
      toast.success(ok);
      await mutate();
    } catch (err) {
      toast.error('Não foi possível atualizar', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function resendInvite(m: Member) {
    setBusy(`invite:${m.userId}`);
    try {
      const r = await api.post<{ to?: string }>(`/members/${m.userId}/resend-invite`);
      toast.success(`Convite reenviado para ${r?.to || m.email}`, 'O link anterior deixou de valer.');
    } catch (err) {
      toast.error('Não foi possível reenviar o convite', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!removing) return;
    setBusy('remove');
    try {
      await api.delete(`/members/${removing.userId}`);
      toast.success('Acesso removido');
      setRemoving(null);
      await mutate();
    } catch (err) {
      toast.error('Não foi possível remover', errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Usuários da empresa</CardTitle>
        {manage && (
          <Button onClick={() => setAddOpen(true)}>
            <Plus className="h-4 w-4" /> Adicionar usuário
          </Button>
        )}
      </CardHeader>
      {error && <Alert tone="danger" className="m-4">{errorMessage(error)}</Alert>}
      <Table>
        <THead>
          <tr>
            <TH>Usuário</TH>
            <TH>Perfil</TH>
            <TH>Status</TH>
            <TH>Último acesso</TH>
            {manage && <TH className="text-right">Ações</TH>}
          </tr>
        </THead>
        <TBody>
          {isLoading && <TableMessage colSpan={5}>Carregando...</TableMessage>}
          {data?.map((m) => {
            const self = m.userId === me?.user.id;
            const lockedOwner = m.role === 'OWNER' && !isOwner;
            return (
              <TR key={m.userId}>
                <TD>
                  <p className="font-medium">
                    {m.name} {self && <span className="text-xs text-muted-foreground">(você)</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">{m.email}</p>
                </TD>
                <TD>
                  {manage && !self && !lockedOwner ? (
                    <Select className="h-8 w-[160px] text-xs" value={m.role} disabled={busy === m.userId} onChange={(e) => void update(m, { role: e.target.value }, 'Perfil atualizado')} aria-label="Perfil">
                      {MEMBER_ROLES.filter((r) => isOwner || r !== 'OWNER').map((r) => (
                        <option key={r} value={r}>
                          {ROLE_LABELS[r]}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    ROLE_LABELS[m.role]
                  )}
                </TD>
                <TD>
                  <div className="flex flex-wrap gap-1">
                    {m.status !== 'ACTIVE' ? (
                      <Badge tone="neutral">Desativado</Badge>
                    ) : m.invitePending ? (
                      <Badge tone="warning" title="O usuário ainda não definiu a senha pelo link do convite">
                        Convite pendente
                      </Badge>
                    ) : (
                      <Badge tone="success">Ativo</Badge>
                    )}
                    {m.mfaEnabled && (
                      <Badge tone="info">
                        <ShieldCheck className="h-3 w-3" /> MFA
                      </Badge>
                    )}
                  </div>
                </TD>
                <TD className="whitespace-nowrap text-muted-foreground">{formatDateTime(m.lastLoginAt)}</TD>
                {manage && (
                  <TD className="text-right">
                    {!self && !lockedOwner && (
                      <div className="flex justify-end gap-2">
                        {m.status === 'ACTIVE' && m.invitePending && emailEnabled && (
                          <Button size="sm" variant="ghost" loading={busy === `invite:${m.userId}`} disabled={!!busy} onClick={() => void resendInvite(m)}>
                            <MailPlus className="h-3.5 w-3.5" /> Reenviar convite
                          </Button>
                        )}
                        {m.status === 'ACTIVE' ? (
                          <Button size="sm" variant="outline" onClick={() => setRemoving(m)}>
                            Desativar
                          </Button>
                        ) : (
                          <Button size="sm" variant="outline" loading={busy === m.userId} onClick={() => void update(m, { status: 'ACTIVE' }, 'Usuário reativado')}>
                            Reativar
                          </Button>
                        )}
                      </div>
                    )}
                  </TD>
                )}
              </TR>
            );
          })}
        </TBody>
      </Table>
      <AddMemberDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        allowOwner={isOwner}
        emailEnabled={emailEnabled}
        onCreated={(r) => {
          if (r.invited) toast.success(`Convite enviado para ${r.email}`, 'O usuário define a senha pelo link do e-mail (válido por 7 dias).');
          else toast.success('Usuário adicionado');
          void mutate();
        }}
      />
      <ConfirmDialog
        open={!!removing}
        onClose={() => setRemoving(null)}
        onConfirm={remove}
        loading={busy === 'remove'}
        danger
        title="Desativar acesso"
        confirmLabel="Desativar"
        description={`${removing?.name} perderá o acesso a esta empresa e as sessões abertas serão encerradas.`}
      />
    </Card>
  );
}
