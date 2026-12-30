import { Body, Controller, ForbiddenException, Get, HttpCode, HttpException, HttpStatus, Inject, Param, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import {
  acceptInviteSchema,
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  mfaCodeSchema,
  resetPasswordSchema,
  switchTenantSchema,
} from '@lead/shared';
import type { z } from 'zod';
import { ENV, Env } from '../config/env';
import type { AuthUser } from '../common/auth-user';
import { requestHost } from '../common/custom-domain.service';
import { CurrentUser, NoTenant, Public, RateLimit } from '../common/decorators';
import { RedisService } from '../common/redis.service';
import { zod } from '../common/zod.pipe';
import { AuthService, SessionResult } from './auth.service';

const COOKIE = 'lp_rt';
const COOKIE_PATH = '/api/v1/auth';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService, private readonly redis: RedisService, @Inject(ENV) private readonly env: Env) {}

  private client(req: Request) {
    return { ip: req.ip, userAgent: req.headers['user-agent'], host: requestHost(req) };
  }

  private setCookie(res: Response, s: SessionResult) {
    res.cookie(COOKIE, s.refreshToken, {
      httpOnly: true,
      secure: this.env.COOKIE_SECURE,
      sameSite: 'strict',
      path: COOKIE_PATH,
      expires: s.refreshExpiresAt,
    });
  }

  /** Proteção CSRF para rotas baseadas em cookie: exige header customizado (bloqueado cross-site pelo CORS). */
  private assertCsrf(req: Request) {
    if (req.headers['x-requested-with'] !== 'lead-platform') throw new ForbiddenException('Requisição inválida');
  }

  @Public()
  @Post('login')
  @HttpCode(200)
  @RateLimit({ limit: 10, windowSeconds: 300, key: 'ip+body:email' })
  async login(@Body(zod(loginSchema)) body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const { session, mfaSetupRequired } = await this.auth.login(body, this.client(req));
    this.setCookie(res, session);
    return { accessToken: session.accessToken, expiresIn: session.expiresIn, mfaSetupRequired };
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  @RateLimit({ limit: 60, windowSeconds: 60 })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.assertCsrf(req);
    try {
      const s = await this.auth.refresh(req.cookies?.[COOKIE], this.client(req));
      this.setCookie(res, s);
      return { accessToken: s.accessToken, expiresIn: s.expiresIn };
    } catch (err: any) {
      // Em corrida entre abas, a outra aba já recebeu o cookie novo: não apagá-lo.
      if (err?.getResponse?.()?.code !== 'REFRESH_RACE') res.clearCookie(COOKIE, { path: COOKIE_PATH });
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    this.assertCsrf(req);
    await this.auth.logout(req.cookies?.[COOKIE]);
    res.clearCookie(COOKIE, { path: COOKIE_PATH });
    return { ok: true };
  }

  @NoTenant()
  @Get('me')
  me(@CurrentUser() user: AuthUser, @Req() req: Request) {
    return this.auth.me(user, requestHost(req));
  }

  @NoTenant()
  @Post('switch-tenant')
  @HttpCode(200)
  switchTenant(@CurrentUser() user: AuthUser, @Body(zod(switchTenantSchema)) body: { tenantId: string }, @Req() req: Request) {
    return this.auth.switchTenant(user, body.tenantId, requestHost(req));
  }

  @NoTenant()
  @Post('mfa/setup')
  mfaSetup(@CurrentUser() user: AuthUser) {
    return this.auth.mfaSetup(user);
  }

  @NoTenant()
  @Post('mfa/enable')
  @HttpCode(200)
  @RateLimit({ limit: 10, windowSeconds: 300, key: 'user' })
  mfaEnable(@CurrentUser() user: AuthUser, @Body(zod(mfaCodeSchema)) body: { code: string }) {
    return this.auth.mfaEnable(user, body.code);
  }

  @NoTenant()
  @Post('mfa/disable')
  @HttpCode(200)
  @RateLimit({ limit: 10, windowSeconds: 300, key: 'user' })
  mfaDisable(@CurrentUser() user: AuthUser, @Body(zod(mfaCodeSchema)) body: { code: string }) {
    return this.auth.mfaDisable(user, body.code);
  }

  @NoTenant()
  @Post('password')
  @HttpCode(200)
  @RateLimit({ limit: 5, windowSeconds: 300, key: 'user' })
  async changePassword(
    @CurrentUser() user: AuthUser,
    @Body(zod(changePasswordSchema)) body: { currentPassword: string; newPassword: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const s = await this.auth.changePassword(user, body.currentPassword, body.newPassword, this.client(req));
    this.setCookie(res, s);
    return { accessToken: s.accessToken, expiresIn: s.expiresIn };
  }

  // ------------------------------------------------- redefinição de senha
  /** Sempre `{ ok: true }`: não revela se o e-mail está cadastrado. */
  @Public()
  @Post('password/forgot')
  @HttpCode(200)
  @RateLimit({ limit: 5, windowSeconds: 900, key: 'ip+body:email' })
  async forgotPassword(@Body(zod(forgotPasswordSchema)) body: z.infer<typeof forgotPasswordSchema>, @Req() req: Request) {
    // Segundo limite, só por IP (o guard aplica um limite por rota): 20 pedidos por hora.
    const bucket = Math.floor(Date.now() / 1000 / 3600);
    if ((await this.redis.hit(`rl:AuthController.forgotPassword:ip:${req.ip || 'unknown'}:${bucket}`, 3600)) > 20) {
      throw new HttpException({ message: 'Muitas requisições, tente novamente em instantes' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    this.auth.requestPasswordResetInBackground(body.email, this.client(req));
    return { ok: true };
  }

  @Public()
  @Post('password/reset')
  @HttpCode(200)
  @RateLimit({ limit: 10, windowSeconds: 900 })
  resetPassword(@Body(zod(resetPasswordSchema)) body: z.infer<typeof resetPasswordSchema>, @Req() req: Request) {
    return this.auth.resetPassword(body.token, body.password, this.client(req));
  }

  // -------------------------------------------------------------- convite
  @Public()
  @Get('invite/:token')
  @RateLimit({ limit: 30, windowSeconds: 60 })
  invite(@Param('token') token: string) {
    return this.auth.getInvite(String(token).slice(0, 200));
  }

  @Public()
  @Post('invite/accept')
  @HttpCode(200)
  @RateLimit({ limit: 10, windowSeconds: 900 })
  acceptInvite(@Body(zod(acceptInviteSchema)) body: z.infer<typeof acceptInviteSchema>, @Req() req: Request) {
    return this.auth.acceptInvite(body, this.client(req));
  }
}
