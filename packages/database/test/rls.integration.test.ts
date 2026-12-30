/**
 * Teste de isolamento multiempresa (critério de aceitação 17).
 * Requer um PostgreSQL com as migrações e o setup-roles aplicados:
 *   RUN_DB_TESTS=1 DATABASE_URL=postgresql://app_user:...  DATABASE_SYSTEM_URL=... pnpm --filter @lead/database test
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';

const run = process.env.RUN_DB_TESTS === '1';

describe.skipIf(!run)('Row Level Security', () => {
  const system = new Client({ connectionString: process.env.DATABASE_SYSTEM_URL });
  const app = new Client({ connectionString: process.env.DATABASE_URL });
  let tenantA = '';
  let tenantB = '';

  async function asTenant<T>(tenantId: string | null, fn: () => Promise<T>): Promise<T> {
    await app.query('BEGIN');
    try {
      if (tenantId) await app.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      return await fn();
    } finally {
      await app.query('ROLLBACK');
    }
  }

  beforeAll(async () => {
    await system.connect();
    await app.connect();
    const a = await system.query("INSERT INTO tenants (id, name, updated_at) VALUES (gen_random_uuid(), 'RLS A', now()) RETURNING id");
    const b = await system.query("INSERT INTO tenants (id, name, updated_at) VALUES (gen_random_uuid(), 'RLS B', now()) RETURNING id");
    tenantA = a.rows[0].id;
    tenantB = b.rows[0].id;
    await system.query("INSERT INTO contacts (id, tenant_id, name, phone, updated_at) VALUES (gen_random_uuid(), $1, 'Contato A', '5511900000001', now())", [tenantA]);
    await system.query("INSERT INTO contacts (id, tenant_id, name, phone, updated_at) VALUES (gen_random_uuid(), $1, 'Contato B', '5511900000002', now())", [tenantB]);
  });

  afterAll(async () => {
    await system.query('DELETE FROM lead_tags WHERE tenant_id = ANY($1::uuid[])', [[tenantA, tenantB]]);
    await system.query('DELETE FROM leads WHERE tenant_id = ANY($1::uuid[])', [[tenantA, tenantB]]);
    await system.query('DELETE FROM contacts WHERE tenant_id = ANY($1::uuid[])', [[tenantA, tenantB]]);
    await system.query('DELETE FROM tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
    await Promise.all([system.end(), app.end()]);
  });

  it('sem contexto de tenant, nada é visível', async () => {
    const r = await asTenant(null, () => app.query('SELECT count(*)::int AS n FROM contacts'));
    expect(r.rows[0].n).toBe(0);
  });

  it('cada tenant vê apenas os próprios registros', async () => {
    const r = await asTenant(tenantA, () => app.query('SELECT name FROM contacts'));
    expect(r.rows.map((x) => x.name)).toEqual(['Contato A']);
  });

  it('não permite gravar dados em outro tenant', async () => {
    await expect(
      asTenant(tenantA, () =>
        app.query("INSERT INTO contacts (id, tenant_id, name, updated_at) VALUES (gen_random_uuid(), $1, 'Invasor', now())", [tenantB]),
      ),
    ).rejects.toThrow(/row-level security/i);
  });

  it('não permite mover registros para outro tenant', async () => {
    await expect(asTenant(tenantA, () => app.query('UPDATE contacts SET tenant_id = $1', [tenantB]))).rejects.toThrow(/row-level security/i);
  });

  it('app_user não acessa tabelas de sistema', async () => {
    await expect(app.query('SELECT password_hash FROM users LIMIT 1')).rejects.toThrow(/permission denied/i);
  });

  it('app_user não acessa tokens de redefinição de senha e convite', async () => {
    await expect(app.query('SELECT token_hash FROM auth_tokens LIMIT 1')).rejects.toThrow(/permission denied/i);
  });

  it('auditoria é somente inserção', async () => {
    await expect(asTenant(tenantA, () => app.query('DELETE FROM audit_logs'))).rejects.toThrow(/permission denied/i);
  });

  describe('etiquetas de lead', () => {
    let leadA = '';
    let tagB = '';

    beforeAll(async () => {
      const c = await system.query('SELECT id FROM contacts WHERE tenant_id = $1', [tenantA]);
      const l = await system.query(
        'INSERT INTO leads (id, tenant_id, contact_id, updated_at) VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id',
        [tenantA, c.rows[0].id],
      );
      leadA = l.rows[0].id;
      await system.query("INSERT INTO lead_tags (id, tenant_id, name, color, updated_at) VALUES (gen_random_uuid(), $1, 'VIP', '#2563eb', now())", [tenantA]);
      const t = await system.query("INSERT INTO lead_tags (id, tenant_id, name, color, updated_at) VALUES (gen_random_uuid(), $1, 'Só B', '#16a34a', now()) RETURNING id", [tenantB]);
      tagB = t.rows[0].id;
    });

    it('cada empresa vê só as próprias etiquetas', async () => {
      const r = await asTenant(tenantA, () => app.query('SELECT name FROM lead_tags'));
      expect(r.rows.map((x) => x.name)).toEqual(['VIP']);
    });

    it('nome é único por empresa sem diferenciar maiúsculas', async () => {
      await expect(
        asTenant(tenantA, () => app.query("INSERT INTO lead_tags (id, tenant_id, name, color, updated_at) VALUES (gen_random_uuid(), $1, 'vip', '#000000', now())", [tenantA])),
      ).rejects.toThrow(/duplicate key/i);
      // A mesma etiqueta pode existir em outra empresa.
      await asTenant(tenantB, () => app.query("INSERT INTO lead_tags (id, tenant_id, name, color, updated_at) VALUES (gen_random_uuid(), $1, 'VIP', '#000000', now())", [tenantB]));
    });

    it('rejeita cor fora do formato #rrggbb', async () => {
      await expect(
        asTenant(tenantA, () => app.query("INSERT INTO lead_tags (id, tenant_id, name, color, updated_at) VALUES (gen_random_uuid(), $1, 'Cor', 'blue', now())", [tenantA])),
      ).rejects.toThrow(/lead_tags_color_hex/);
    });

    it('não aplica etiqueta de outra empresa a um lead', async () => {
      // Mesmo com o contexto certo, a FK composta (tenant_id, tag_id) impede misturar empresas.
      await expect(
        asTenant(tenantA, () => app.query('INSERT INTO lead_tag_assignments (tenant_id, lead_id, tag_id) VALUES ($1, $2, $3)', [tenantA, leadA, tagB])),
      ).rejects.toThrow(/foreign key/i);
    });
  });
});

