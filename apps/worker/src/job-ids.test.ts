import { Job } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { queueJobId } from '@lead/shared';

/** Roda a mesma validação que o BullMQ aplica ao adicionar um job (Queue.add). */
function bullmqAccepts(jobId: string) {
  const validate = (Job.prototype as any).validateOptions as (this: unknown, jobData: unknown) => void;
  validate.call({ name: 'teste', opts: { jobId } }, { data: '{}' });
}

describe('IDs de job aceitos pelo BullMQ', () => {
  const uuid = '7d0e8c3e-3b8f-4a43-9a51-0c6b3c1f2a10';

  it('o formato antigo com ":" e duas partes é recusado (bug que este helper evita)', () => {
    expect(() => bullmqAccepts(`conv:${uuid}`)).toThrow(/cannot contain/);
  });

  it.each([
    ['conv', uuid],
    ['ev', uuid, 'evt:com:dois-pontos'],
    ['hc', uuid, 29_000_000],
    ['sync', uuid, 490_000],
    ['requeue', uuid, 3],
  ])('queueJobId(%s, ...) é aceito', (prefix, ...parts) => {
    const id = queueJobId(prefix as string, ...(parts as Array<string | number>));
    expect(id).not.toContain(':');
    expect(() => bullmqAccepts(id)).not.toThrow();
  });
});
