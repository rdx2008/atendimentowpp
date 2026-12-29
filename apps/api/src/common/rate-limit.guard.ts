import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RATE_LIMIT, RateLimitOptions } from './decorators';
import { RedisService } from './redis.service';

/** Rate limiting distribuído (Redis) — funciona com várias réplicas da API. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly redis: RedisService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const opts = this.reflector.getAllAndOverride<RateLimitOptions>(RATE_LIMIT, [ctx.getHandler(), ctx.getClass()]);
    if (!opts) return true;
    const req = ctx.switchToHttp().getRequest();
    const route = `${ctx.getClass().name}.${ctx.getHandler().name}`;

    let subject = req.ip || 'unknown';
    if (opts.key === 'user') subject = req.user?.userId || subject;
    else if (opts.key?.startsWith('ip+body:')) subject = `${subject}:${String(req.body?.[opts.key.slice(8)] || '').toLowerCase()}`;

    const bucket = Math.floor(Date.now() / 1000 / opts.windowSeconds);
    const n = await this.redis.hit(`rl:${route}:${subject}:${bucket}`, opts.windowSeconds);
    if (n > opts.limit) {
      throw new HttpException({ message: 'Muitas requisições, tente novamente em instantes' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    return true;
  }
}
