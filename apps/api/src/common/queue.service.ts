import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { JobsOptions, Queue } from 'bullmq';
import { QUEUES } from '@lead/shared';
import { RedisService } from './redis.service';

type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

const DEFAULTS: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 86400, count: 5000 },
  removeOnFail: { age: 7 * 86400 },
};

@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly queues = new Map<QueueName, Queue>();

  constructor(private readonly redis: RedisService) {}

  private queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, { connection: this.redis.duplicate(), defaultJobOptions: DEFAULTS });
      this.queues.set(name, q);
    }
    return q;
  }

  add<T extends object>(name: QueueName, jobName: string, data: T, opts: JobsOptions = {}) {
    return this.queue(name).add(jobName, data, opts);
  }

  addBulk<T extends object>(name: QueueName, jobs: { name: string; data: T; opts?: JobsOptions }[]) {
    return this.queue(name).addBulk(jobs);
  }

  async counts() {
    const out: Record<string, unknown> = {};
    for (const name of Object.values(QUEUES)) {
      out[name] = await this.queue(name).getJobCounts('waiting', 'active', 'failed', 'delayed');
    }
    return out;
  }

  async onModuleDestroy() {
    await Promise.all([...this.queues.values()].map((q) => q.close()));
  }
}
