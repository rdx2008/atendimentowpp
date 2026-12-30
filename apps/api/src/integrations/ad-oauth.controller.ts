import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Logger, NotFoundException, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash } from 'node:crypto';
import {
  exchangeGoogleCode,
  exchangeMetaCode,
  googleAuthUrl,
  listGoogleAdsAccounts,
  listMetaAdAccounts,
  metaAuthUrl,
  pkcePair,
  randomToken,
  type GoogleAdsAccountOption,
  type MetaAdAccountOption,
} from '@lead/integrations';
import { AD_OAUTH_PROVIDERS, adOAuthConnectSchema, AdSyncJob, QUEUES, type AdOAuthProvider } from '@lead/shared';
import type { z } from 'zod';
import { ENV, Env } from '../config/env';
import type { TenantUser } from '../common/auth-user';
import { AuditService } from '../common/audit.service';
import { CustomDomainService } from '../common/custom-domain.service';
import { DbService } from '../common/db.service';
import { CurrentUser, Public, RateLimit, RequirePermission } from '../common/decorators';
import { QueueService } from '../common/queue.service';
import { RedisService } from '../common/redis.service';
import { SecretsService } from '../common/secrets.service';
import { zod } from '../common/zod.pipe';

const STATE_TTL_S = 600;
/** Link de início (/go) é de uso único e curto: dificulta repassá-lo a outra pessoa. */
const TICKET_TTL_S = 120;
const COOKIE_PATH = '/api/v1/ad-oauth';
const cookieName = (p: AdOAuthProvider) => `lp_adoauth_${p}`;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
const PENDING_TTL_S = 900;
const TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;

interface OAuthState {
  tenantId: string;
  userId: string;
  provider: AdOAuthProvider;
  origin: string;
  /** URL de autorização do Google/Facebook (montada no start, usada pelo /go). */
  authUrl: string;
  codeVerifier?: string;
  /** Hash do cookie gravado no navegador pelo /go: o retorno só vale nesse navegador. */
  browserNonceHash?: string;
}

type AccountOption = (GoogleAdsAccountOption | MetaAdAccountOption) & { externalAccountId: string; name: string | null; currency: string | null };

interface PendingConnection {
  tenantId: string;
  userId: string;
  provider: AdOAuthProvider;
  /** Tokens criptografados (nunca vão para o navegador). */
  credentialsEnc: string;
  identity: string | null;
  expiresAt: string | null;
  accounts: AccountOption[];
}

function parseProvider(p: string): AdOAuthProvider {
  if (!(AD_OAUTH_PROVIDERS as readonly string[]).includes(p)) throw new NotFoundException();
  return p as AdOAuthProvider;
}

/**
 * Conexão de contas de anúncio por login (OAuth) com o app da plataforma:
 * start → Google/Facebook → callback (troca o código, lista as contas) → painel escolhe → connect.
 */
@Controller('ad-oauth')
export class AdOAuthController {
  private readonly logger = new Logger('AdOAuth');

  constructor(
    private readonly db: DbService,
    private readonly redis: RedisService,
    private readonly secrets: SecretsService,
    private readonly audit: AuditService,
    private readonly queues: QueueService,
    private readonly domains: CustomDomainService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private redirectUri(p: AdOAuthProvider) {
    return `${this.env.API_PUBLIC_URL}/api/v1/ad-oauth/${p}/callback`;
  }

  private missing(p: AdOAuthProvider): string[] {
    const req: Record<AdOAuthProvider, Array<keyof Env>> = {
      google: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET', 'GOOGLE_ADS_DEVELOPER_TOKEN'],
      meta: ['META_APP_ID', 'META_APP_SECRET'],
    };
    return req[p].filter((k) => !this.env[k]) as string[];
  }

  /** Quais logins estão disponíveis e as URLs de retorno a cadastrar nos apps do Google e da Meta. */
  @Get('providers')
  @RequirePermission('integrations.manage')
  providers() {
    const info = (p: AdOAuthProvider) => ({ enabled: this.missing(p).length === 0, missing: this.missing(p), redirectUri: this.redirectUri(p) });
    return { google: info('google'), meta: info('meta') };
  }

  @Post(':provider/start')
  @HttpCode(200)
  @RequirePermission('integrations.manage')
  @RateLimit({ limit: 20, windowSeconds: 300, key: 'user' })
  async start(@CurrentUser() u: TenantUser, @Param('provider') raw: string, @Req() req: Request) {
    const provider = parseProvider(raw);
    const missing = this.missing(provider);
    if (missing.length) throw new BadRequestException(`Login não configurado na plataforma. Defina no Coolify: ${missing.join(', ')}`);

    // Volta para o painel principal ou para o domínio próprio DESTA empresa (nunca o de outra).
    const origin = await this.returnOrigin(req.headers.origin, u.tenantId);
    const state = randomToken(32);
    let authUrl: string;
    let codeVerifier: string | undefined;
    if (provider === 'google') {
      const pkce = pkcePair();
      codeVerifier = pkce.verifier;
      authUrl = googleAuthUrl({ clientId: this.env.GOOGLE_OAUTH_CLIENT_ID!, redirectUri: this.redirectUri('google'), state, codeChallenge: pkce.challenge });
    } else {
      authUrl = metaAuthUrl({ appId: this.env.META_APP_ID!, redirectUri: this.redirectUri('meta'), state, graphVersion: this.env.META_GRAPH_VERSION });
    }
    const st: OAuthState = { tenantId: u.tenantId, userId: u.userId, provider, origin, authUrl, codeVerifier };
    await this.redis.client.set(`adoauth:state:${state}`, JSON.stringify(st), 'EX', STATE_TTL_S);
    const ticket = randomToken(32);
    await this.redis.client.set(`adoauth:ticket:${ticket}`, state, 'EX', TICKET_TTL_S);
    // O navegador abre primeiro o /go (domínio da API), que grava o cookie e segue para o provedor.
    return { url: `${this.env.API_PUBLIC_URL}/api/v1/ad-oauth/${provider}/go?ticket=${ticket}` };
  }

  private async returnOrigin(origin: string | undefined, tenantId: string): Promise<string> {
    if (!origin) return this.env.APP_URL;
    if (origin === this.env.APP_URL) return origin;
    try {
      const host = new URL(origin).hostname;
      const t = await this.domains.tenantForHost(host);
      if (t && t.id === tenantId && (await this.domains.isAllowedOrigin(origin))) return origin;
    } catch {
      /* origem inválida */
    }
    return this.env.APP_URL;
  }

  /** Grava no navegador um cookie que amarra o retorno a ele e redireciona ao Google/Facebook. */
  @Public()
  @Get(':provider/go')
  @RateLimit({ limit: 30, windowSeconds: 60 })
  async go(@Param('provider') raw: string, @Query('ticket') ticket: string | undefined, @Res() res: Response) {
    const provider = parseProvider(raw);
    const fail = () => res.redirect(302, `${this.env.APP_URL}/integracoes?${new URLSearchParams({ tab: 'anuncios', oauth_error: 'expired' })}`);
    const state = typeof ticket === 'string' && TOKEN_RE.test(ticket) ? await this.redis.client.getdel(`adoauth:ticket:${ticket}`) : null;
    if (!state) return fail();
    const key = `adoauth:state:${state}`;
    const raw2 = await this.redis.client.get(key);
    if (!raw2) return fail();
    const st = JSON.parse(raw2) as OAuthState;
    if (st.provider !== provider) return fail();
    const nonce = randomToken(32);
    st.browserNonceHash = sha256(nonce);
    await this.redis.client.set(key, JSON.stringify(st), 'EX', STATE_TTL_S);
    res.cookie(cookieName(provider), nonce, {
      httpOnly: true,
      secure: this.env.API_PUBLIC_URL.startsWith('https://'),
      // Lax: o cookie volta na navegação de retorno vinda do Google/Facebook.
      sameSite: 'lax',
      path: COOKIE_PATH,
      maxAge: STATE_TTL_S * 1000,
    });
    return res.redirect(302, st.authUrl);
  }

  /** Retorno do Google/Facebook (navegação do navegador, sem token da plataforma). */
  @Public()
  @Get(':provider/callback')
  @RateLimit({ limit: 30, windowSeconds: 60 })
  async callback(@Param('provider') raw: string, @Query() q: Record<string, string | undefined>, @Req() req: Request, @Res() res: Response) {
    const back = (origin: string, params: Record<string, string>) =>
      res.redirect(302, `${origin}/integracoes?${new URLSearchParams({ tab: 'anuncios', ...params })}`);
    const provider = parseProvider(raw);

    const state = typeof q.state === 'string' && TOKEN_RE.test(q.state) ? q.state : null;
    // Uso único: o state é apagado na leitura (impede reaproveitar o link de retorno).
    const stored = state ? await this.redis.client.getdel(`adoauth:state:${state}`) : null;
    if (!stored) return back(this.env.APP_URL, { oauth_error: 'expired' });
    const st = JSON.parse(stored) as OAuthState;
    if (st.provider !== provider) return back(st.origin, { oauth_error: 'invalid' });
    // O retorno precisa acontecer no mesmo navegador que abriu o /go (impede capturar o
    // consentimento de outra pessoa com um link repassado).
    const nonce = req.cookies?.[cookieName(provider)];
    res.clearCookie(cookieName(provider), { path: COOKIE_PATH });
    if (!st.browserNonceHash || typeof nonce !== 'string' || sha256(nonce) !== st.browserNonceHash) {
      return back(st.origin, { oauth_error: 'invalid' });
    }
    if (q.error) return back(st.origin, { oauth_error: 'denied' });
    if (typeof q.code !== 'string' || !q.code || q.code.length > 2048) return back(st.origin, { oauth_error: 'invalid' });

    let pending: PendingConnection;
    try {
      if (provider === 'google') {
        const tokens = await exchangeGoogleCode({
          clientId: this.env.GOOGLE_OAUTH_CLIENT_ID!,
          clientSecret: this.env.GOOGLE_OAUTH_CLIENT_SECRET!,
          redirectUri: this.redirectUri('google'),
          code: q.code,
          codeVerifier: st.codeVerifier!,
        });
        if (!tokens.scopes.includes('https://www.googleapis.com/auth/adwords')) return back(st.origin, { oauth_error: 'scope' });
        const accounts = await listGoogleAdsAccounts({
          accessToken: tokens.accessToken,
          developerToken: this.env.GOOGLE_ADS_DEVELOPER_TOKEN!,
          apiVersion: this.env.GOOGLE_ADS_API_VERSION,
        });
        pending = {
          tenantId: st.tenantId,
          userId: st.userId,
          provider,
          credentialsEnc: this.secrets.encryptJson({ authType: 'oauth', refreshToken: tokens.refreshToken }),
          identity: tokens.email ?? null,
          expiresAt: null,
          accounts,
        };
      } else {
        const t = await exchangeMetaCode({
          appId: this.env.META_APP_ID!,
          appSecret: this.env.META_APP_SECRET!,
          redirectUri: this.redirectUri('meta'),
          code: q.code,
          graphVersion: this.env.META_GRAPH_VERSION,
        });
        const accounts = await listMetaAdAccounts({ accessToken: t.accessToken, appSecret: this.env.META_APP_SECRET, graphVersion: this.env.META_GRAPH_VERSION });
        pending = {
          tenantId: st.tenantId,
          userId: st.userId,
          provider,
          credentialsEnc: this.secrets.encryptJson({ authType: 'oauth', accessToken: t.accessToken }),
          identity: t.userName ?? null,
          expiresAt: t.expiresAt ? t.expiresAt.toISOString() : null,
          accounts,
        };
      }
    } catch (err: any) {
      this.logger.warn(`Falha no retorno do login ${provider} (empresa ${st.tenantId}): ${err?.message}`);
      await this.audit.log({ tenantId: st.tenantId, userId: st.userId, action: 'ad_account.oauth_failed', metadata: { provider, error: String(err?.message || err).slice(0, 300) } });
      return back(st.origin, { oauth_error: 'exchange_failed' });
    }
    if (!pending.accounts.length) return back(st.origin, { oauth_error: 'no_accounts' });

    const pendingId = randomToken(24);
    await this.redis.client.set(`adoauth:pending:${pendingId}`, JSON.stringify(pending), 'EX', PENDING_TTL_S);
    return back(st.origin, { oauth: pendingId });
  }

  private async loadPending(u: TenantUser, id: string): Promise<PendingConnection> {
    if (!TOKEN_RE.test(id)) throw new NotFoundException('Conexão expirada. Faça o login novamente.');
    const raw = await this.redis.client.get(`adoauth:pending:${id}`);
    if (!raw) throw new NotFoundException('Conexão expirada. Faça o login novamente.');
    const p = JSON.parse(raw) as PendingConnection;
    // Só quem iniciou o login, na mesma empresa, pode concluir.
    if (p.tenantId !== u.tenantId || p.userId !== u.userId) throw new NotFoundException('Conexão expirada. Faça o login novamente.');
    return p;
  }

  private platformOf(p: AdOAuthProvider) {
    return p === 'google' ? ('GOOGLE_ADS' as const) : ('META_ADS' as const);
  }

  /** Contas encontradas no login, para a empresa escolher quais conectar. */
  @Get('pending/:id')
  @RequirePermission('integrations.manage')
  async pending(@CurrentUser() u: TenantUser, @Param('id') id: string) {
    const p = await this.loadPending(u, id);
    const existing = await this.db.tenant(u.tenantId, (tx) =>
      tx.adAccount.findMany({ where: { platform: this.platformOf(p.provider) }, select: { externalAccountId: true } }),
    );
    const connected = new Set(existing.map((e) => e.externalAccountId));
    return {
      provider: p.provider,
      identity: p.identity,
      expiresAt: p.expiresAt,
      accounts: p.accounts.map((a) => ({ ...a, alreadyConnected: connected.has(a.externalAccountId) })),
    };
  }

  /** Conecta (ou reconecta) as contas escolhidas com o acesso obtido no login. */
  @Post('pending/:id/connect')
  @HttpCode(200)
  @RequirePermission('integrations.manage')
  async connect(@CurrentUser() u: TenantUser, @Param('id') id: string, @Body(zod(adOAuthConnectSchema)) body: z.infer<typeof adOAuthConnectSchema>) {
    const p = await this.loadPending(u, id);
    const wanted = new Set(body.externalAccountIds);
    const chosen = p.accounts.filter((a) => wanted.has(a.externalAccountId));
    if (chosen.length !== wanted.size) throw new BadRequestException('Conta não encontrada no login');

    const base = this.secrets.decryptJson<Record<string, string>>(p.credentialsEnc);
    const platform = this.platformOf(p.provider);
    const expireAt = p.expiresAt ? new Date(p.expiresAt) : null;
    const now = new Date();

    const accounts = await this.db.tenant(u.tenantId, async (tx) => {
      const out = [];
      for (const a of chosen) {
        const loginCustomerId = 'loginCustomerId' in a ? a.loginCustomerId : undefined;
        const credentialsEnc = this.secrets.encryptJson(p.provider === 'google' && loginCustomerId ? { ...base, loginCustomerId } : base);
        const common = {
          credentialsEnc,
          authMethod: 'OAUTH' as const,
          credentialsExpireAt: expireAt,
          connectedBy: u.userId,
          connectedIdentity: p.identity,
          connectedAt: now,
          connectionStatus: 'PENDING' as const,
          statusReason: null,
        };
        out.push(
          await tx.adAccount.upsert({
            where: { tenantId_platform_externalAccountId: { tenantId: u.tenantId, platform, externalAccountId: a.externalAccountId } },
            update: { ...common, ...(a.name ? { accountName: a.name } : {}) },
            create: {
              ...common,
              tenantId: u.tenantId,
              platform,
              externalAccountId: a.externalAccountId,
              accountName: a.name,
              currency: (a.currency || 'BRL').slice(0, 3).toUpperCase(),
            },
            omit: { credentialsEnc: true },
          }),
        );
      }
      return out;
    });

    await this.redis.client.del(`adoauth:pending:${id}`);
    await this.audit.forUser(u, 'ad_account.oauth_connected', 'ad_account', accounts[0]?.id, {
      provider: p.provider,
      identity: p.identity,
      externalAccountIds: [...wanted],
    });
    for (const acc of accounts) await this.queues.add<AdSyncJob>(QUEUES.AD_SYNC, 'sync', { tenantId: u.tenantId, adAccountId: acc.id, days: 30 });
    return accounts;
  }
}
