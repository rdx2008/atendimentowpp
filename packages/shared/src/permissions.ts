import type { MemberRole } from './enums';

/** Matriz de permissões por papel. Super Admin é tratado à parte. */
export const PERMISSIONS = {
  'tenant.manage': ['OWNER', 'ADMIN'],
  'users.manage': ['OWNER', 'ADMIN'],
  'teams.manage': ['OWNER', 'ADMIN', 'MANAGER'],
  'websites.manage': ['OWNER', 'ADMIN'],
  'integrations.manage': ['OWNER', 'ADMIN'],
  'whatsapp.manage': ['OWNER', 'ADMIN'],
  'conversations.all': ['OWNER', 'ADMIN', 'MANAGER'],
  'conversations.own': ['OWNER', 'ADMIN', 'MANAGER', 'AGENT'],
  'conversations.assign': ['OWNER', 'ADMIN', 'MANAGER'],
  'leads.write': ['OWNER', 'ADMIN', 'MANAGER', 'AGENT'],
  /** Criar, editar e excluir etiquetas (aplicar etiqueta em lead usa leads.write). */
  'tags.manage': ['OWNER', 'ADMIN', 'MANAGER'],
  'leads.read': ['OWNER', 'ADMIN', 'MANAGER', 'AGENT', 'VIEWER'],
  'reports.read': ['OWNER', 'ADMIN', 'MANAGER', 'VIEWER'],
  'data.export': ['OWNER', 'ADMIN'],
  'audit.read': ['OWNER', 'ADMIN'],
} as const satisfies Record<string, readonly MemberRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function hasPermission(role: MemberRole | undefined | null, permission: Permission): boolean {
  if (!role) return false;
  return (PERMISSIONS[permission] as readonly string[]).includes(role);
}
