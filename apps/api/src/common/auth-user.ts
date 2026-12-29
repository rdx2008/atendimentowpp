import type { MemberRole } from '@lead/shared';

export interface AuthUser {
  userId: string;
  /** Tenant ativo da sessão (null para Super Admin fora de uma empresa). */
  tenantId: string | null;
  role: MemberRole | null;
  isSuperAdmin: boolean;
  mfaEnabled: boolean;
  familyId: string;
  ip?: string;
}

/** Usuário autenticado com tenant garantido pelo guard. */
export interface TenantUser extends AuthUser {
  tenantId: string;
  role: MemberRole;
}

export interface AccessTokenPayload {
  sub: string;
  tid: string | null;
  sa: boolean;
  mfa: boolean;
  fam: string;
}
