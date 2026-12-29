import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Permission } from '@lead/shared';

export const IS_PUBLIC = 'isPublic';
export const NO_TENANT = 'noTenant';
export const SUPER_ADMIN = 'superAdmin';
export const PERMISSION = 'permission';
export const RATE_LIMIT = 'rateLimit';

/** Rota sem autenticação (tracking, webhooks, login). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Autenticada, mas não exige empresa ativa na sessão. */
export const NoTenant = () => SetMetadata(NO_TENANT, true);
/** Restrita ao Super Admin (com MFA ativo). */
export const SuperAdminOnly = () => SetMetadata(SUPER_ADMIN, true);
export const RequirePermission = (p: Permission) => SetMetadata(PERMISSION, p);

export interface RateLimitOptions {
  limit: number;
  windowSeconds: number;
  /** ip | user | ip+param:<nome> */
  key?: 'ip' | 'user' | string;
}
export const RateLimit = (opts: RateLimitOptions) => SetMetadata(RATE_LIMIT, opts);

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  return ctx.switchToHttp().getRequest().user;
});

export const ClientIp = createParamDecorator((_data: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest();
  return req.ip as string;
});
