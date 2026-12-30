/**
 * Cria/atualiza os papéis de banco usados pela aplicação (idempotente).
 *
 *  - app_user   : usado pela API em requisições de tenant. Sujeito a RLS.
 *  - app_system : usado por worker, webhooks e Super Admin. BYPASSRLS.
 *
 * Executado pelo serviço `migrate` a cada deploy, após `prisma migrate deploy`,
 * com a conexão de superusuário (DATABASE_ADMIN_URL).
 */
import { Client } from 'pg';

const ROLE_RE = /^[a-z_][a-z0-9_]{0,62}$/;

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  return v;
}

async function ensureRole(c: Client, name: string, password: string, bypassRls: boolean) {
  if (!ROLE_RE.test(name)) throw new Error(`Nome de papel inválido: ${name}`);
  if (password.length < 16) throw new Error(`Senha do papel ${name} muito curta (mínimo 16)`);
  const exists = await c.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [name]);
  const verb = exists.rowCount ? 'ALTER' : 'CREATE';
  const attrs = `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE ${bypassRls ? 'BYPASSRLS' : 'NOBYPASSRLS'}`;
  const { rows } = await c.query(`SELECT format('${verb} ROLE %I WITH ${attrs} PASSWORD %L', $1::text, $2::text) AS sql`, [
    name,
    password,
  ]);
  await c.query(rows[0].sql);
}

async function main() {
  const c = new Client({ connectionString: required('DATABASE_ADMIN_URL') });
  await c.connect();
  const appUser = process.env.APP_DB_USER || 'app_user';
  const sysUser = process.env.SYSTEM_DB_USER || 'app_system';

  try {
    await ensureRole(c, appUser, required('APP_DB_PASSWORD'), false);
    await ensureRole(c, sysUser, required('SYSTEM_DB_PASSWORD'), true);

    const db = (await c.query('SELECT current_database() AS db')).rows[0].db as string;
    const q = (sql: string) => c.query(sql);
    const ident = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const roles = `${ident(appUser)}, ${ident(sysUser)}`;

    // Colunas DateTime do Prisma são `timestamp` sem fuso e interpretadas como UTC.
    // Fixar UTC evita deslocamento quando o SQL usa now() (o servidor pode estar em outro fuso).
    await q(`ALTER DATABASE ${ident(db)} SET timezone TO 'UTC'`);
    for (const r of [appUser, sysUser]) await q(`ALTER ROLE ${ident(r)} SET timezone TO 'UTC'`);

    await q(`GRANT CONNECT ON DATABASE ${ident(db)} TO ${roles}`);
    await q(`GRANT USAGE ON SCHEMA public TO ${roles}`);
    await q(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${roles}`);
    await q(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${roles}`);

    // Tabelas de sistema: apenas app_system.
    for (const t of ['users', 'refresh_tokens', 'webhook_inbox', 'auth_tokens']) {
      await q(`REVOKE ALL ON TABLE ${t} FROM ${ident(appUser)}`);
    }
    await q(`REVOKE INSERT, UPDATE, DELETE ON TABLE plans FROM ${ident(appUser)}`);
    await q(`REVOKE ALL ON TABLE _prisma_migrations FROM ${roles}`);

    // Auditoria append-only.
    await q(`REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM ${roles}`);

    // Reaplica RLS em tabelas criadas por migrações futuras.
    await q('SELECT app_apply_tenant_rls()');

    console.log(JSON.stringify({ level: 'info', msg: 'Papéis e permissões de banco configurados', roles: [appUser, sysUser] }));
  } finally {
    await c.end();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ level: 'error', msg: 'Falha ao configurar papéis', error: String(err?.message || err) }));
  process.exit(1);
});
