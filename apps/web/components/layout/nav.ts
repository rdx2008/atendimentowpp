import {
  BarChart3,
  Building2,
  Contact,
  LayoutDashboard,
  Megaphone,
  MessageSquare,
  Plug,
  Radar,
  Settings,
  SquareKanban,
  Tags,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { hasPermission, type MemberRole, type Permission } from '@lead/shared';

export interface NavItem {
  href: string;
  label: string;
  icon: LucideIcon;
  /** Alguma das permissões (OU). */
  any?: Permission[];
  superAdmin?: boolean;
  /** Disponível sem empresa ativa. */
  noTenant?: boolean;
}

export const NAV_ITEMS: NavItem[] = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, any: ['reports.read'] },
  { href: '/atendimento', label: 'Atendimento', icon: MessageSquare, any: ['conversations.own'] },
  { href: '/leads', label: 'Leads', icon: Users, any: ['leads.read'] },
  { href: '/funil', label: 'Funil', icon: SquareKanban, any: ['leads.read'] },
  { href: '/contatos', label: 'Contatos', icon: Contact, any: ['leads.read'] },
  { href: '/campanhas', label: 'Campanhas', icon: Megaphone, any: ['reports.read'] },
  { href: '/rastreamento', label: 'Rastreamento', icon: Radar, any: ['websites.manage', 'reports.read'] },
  { href: '/tags', label: 'Saúde das tags', icon: Tags, any: ['reports.read'] },
  { href: '/integracoes', label: 'Integrações', icon: Plug, any: ['integrations.manage', 'whatsapp.manage'] },
  { href: '/relatorios', label: 'Relatórios', icon: BarChart3, any: ['reports.read'] },
  { href: '/empresas', label: 'Empresas', icon: Building2, superAdmin: true, noTenant: true },
  { href: '/configuracoes', label: 'Configurações', icon: Settings, noTenant: true },
];

export function canSee(item: NavItem, ctx: { role: MemberRole | null; isSuperAdmin: boolean; hasTenant: boolean }) {
  if (item.superAdmin) return ctx.isSuperAdmin;
  if (!ctx.hasTenant && !item.noTenant) return false;
  if (!item.any) return true;
  return item.any.some((p) => hasPermission(ctx.role, p));
}

export function visibleNav(ctx: { role: MemberRole | null; isSuperAdmin: boolean; hasTenant: boolean }) {
  return NAV_ITEMS.filter((i) => canSee(i, ctx));
}

/** Primeira rota permitida ao usuário (para redirecionamentos). */
export function homeRoute(ctx: { role: MemberRole | null; isSuperAdmin: boolean; hasTenant: boolean }) {
  return visibleNav(ctx)[0]?.href ?? '/configuracoes';
}
