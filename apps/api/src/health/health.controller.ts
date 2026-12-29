import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { DbService } from '../common/db.service';
import { Public } from '../common/decorators';
import { RedisService } from '../common/redis.service';

@Controller('health')
export class HealthController {
  constructor(private readonly db: DbService, private readonly redis: RedisService) {}

  /** Usado pelo healthcheck do Docker/Coolify. */
  @Public()
  @Get()
  async health() {
    const [db, redis] = await Promise.all([
      this.db.ping().then(() => 'ok').catch(() => 'down'),
      this.redis.client.ping().then(() => 'ok').catch(() => 'down'),
    ]);
    const body = { status: db === 'ok' && redis === 'ok' ? 'ok' : 'degraded', db, redis, time: new Date().toISOString() };
    if (body.status !== 'ok') throw new ServiceUnavailableException(body);
    return body;
  }
}
