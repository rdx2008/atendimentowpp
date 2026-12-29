/**
 * Seed idempotente: planos padrão e Super Admin inicial.
 * O Super Admin só é criado se SUPERADMIN_EMAIL e SUPERADMIN_PASSWORD estiverem definidos
 * e o e-mail ainda não existir. A senha deve ser trocada e o MFA ativado no primeiro acesso.
 */
import { hash } from '@node-rs/argon2';
import { createPrismaClient, DEFAULT_PLAN_LIMITS } from '../index';

const PLANS = [
  { code: 'starter', name: 'Starter', limits: { ...DEFAULT_PLAN_LIMITS, maxWebsites: 2, maxWhatsappAccounts: 1, maxUsers: 5, maxEventsPerMonth: 100000 } },
  { code: 'pro', name: 'Pro', limits: { ...DEFAULT_PLAN_LIMITS } },
  { code: 'enterprise', name: 'Enterprise', limits: { maxWebsites: 50, maxWhatsappAccounts: 30, maxUsers: 200, maxEventsPerMonth: 10000000, maxStorageMb: 102400 } },
];

async function main() {
  const url = process.env.DATABASE_ADMIN_URL;
  if (!url) throw new Error('DATABASE_ADMIN_URL ausente');
  const prisma = createPrismaClient(url);
  try {
    for (const p of PLANS) {
      await prisma.plan.upsert({ where: { code: p.code }, update: { name: p.name, limits: p.limits }, create: p });
    }

    const email = process.env.SUPERADMIN_EMAIL?.toLowerCase().trim();
    const password = process.env.SUPERADMIN_PASSWORD;
    if (email && password) {
      if (password.length < 12) throw new Error('SUPERADMIN_PASSWORD deve ter ao menos 12 caracteres');
      const existing = await prisma.user.findUnique({ where: { email } });
      if (!existing) {
        await prisma.user.create({
          data: {
            name: process.env.SUPERADMIN_NAME || 'Super Admin',
            email,
            passwordHash: await hash(password),
            isSuperAdmin: true,
          },
        });
        await prisma.auditLog.create({ data: { action: 'superadmin.bootstrap', entityType: 'user', metadataJson: { email } } });
        console.log(JSON.stringify({ level: 'info', msg: 'Super Admin criado', email }));
      }
    }
    console.log(JSON.stringify({ level: 'info', msg: 'Seed concluído' }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({ level: 'error', msg: 'Falha no seed', error: String(err?.message || err) }));
  process.exit(1);
});
