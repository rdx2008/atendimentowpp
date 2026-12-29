# Lead Platform — SaaS de Leads, WhatsApp e Inteligência de Conversões

Plataforma multiempresa que liga **aquisição de tráfego → atendimento no WhatsApp → receita**: rastreia o visitante no site, correlaciona o clique com a mensagem recebida, organiza o atendimento e o funil, e devolve as conversões ao Google Ads, à Meta e ao GA4.

- **Implantação:** [docs/deployment/COOLIFY.md](docs/deployment/COOLIFY.md)
- **Validação do escopo e brechas:** [docs/ANALISE-DE-ESCOPO.md](docs/ANALISE-DE-ESCOPO.md)

## Arquitetura

Monólito modular (NestJS) + worker separado com o mesmo código, frontend Next.js e um tracker JavaScript independente.

```text
            sites dos clientes                         Meta / Google / GA4
                   │ tracker.min.js (7 KB)                     ▲
                   ▼                                           │ conversões
┌──────────┐   ┌──────────────────────────┐   BullMQ   ┌──────────────┐
│  web     │──▶│  api  (NestJS, /api/v1)  │──────────▶│   worker     │
│ Next.js  │   │  auth · RLS · webhooks   │◀──Redis──▶│ filas, sync, │
└──────────┘   │  Socket.IO (adapter)     │  pub/sub   │ health check │
               └─────┬───────────┬────────┘            └──────┬───────┘
                     │           │ rede interna               │
              ┌──────▼───┐ ┌─────▼──────┐ ┌────────┐ ┌────────▼──┐
              │PostgreSQL│ │ Evolution  │ │ MinIO  │ │   Redis   │
              │ + RLS    │ │ (QR Code)  │ │ mídias │ │filas/cache│
              └──────────┘ └────────────┘ └────────┘ └───────────┘
```

| Pasta | Conteúdo |
|---|---|
| `apps/api` | API REST + webhooks + Socket.IO (NestJS) |
| `apps/worker` | Processamento: eventos, mensagens, envio, conversões, sincronização de anúncios, monitoramento, retenção |
| `apps/web` | Painel (Next.js + Tailwind, componentes no padrão shadcn) |
| `apps/tracker` | Script de rastreamento (`tracker.min.js`) |
| `packages/database` | Schema Prisma, migrações, RLS, papéis de banco, seed |
| `packages/shared` | Contratos de eventos, schemas Zod (API e web), permissões, normalização de telefone |
| `packages/integrations` | Conectores: WhatsApp Cloud API, Evolution API, Meta CAPI/Marketing, Google Ads, GA4, criptografia |
| `infrastructure/backups` | Backup criptografado para S3 externo + restauração |

### WhatsApp: dois provedores, uma interface

`WhatsAppProvider` (`packages/integrations/src/whatsapp/types.ts`) é o contrato da seção 6.1. O atendimento só conhece essa interface:

- **Cloud API (oficial):** webhooks assinados (`X-Hub-Signature-256`), templates, janela de 24h.
- **Etiquetas de lead:** etiquetas com nome e cor por empresa, filtro na lista de leads e exibição no funil.
- **Marca e domínio próprio:** logo e cor por empresa; domínio próprio opcional do painel, com verificação automática.
- **Evolution API (QR Code):** instância por número, QR Code em tempo real via Socket.IO, instância da Evolution já existente (EVOLUTION_API_URL), webhooks com token secreto por número. *Não oficial: veja os riscos na análise.*

### Segurança multiempresa

- `tenant_id` em todas as tabelas + **PostgreSQL RLS** com papel `app_user` e contexto `set_config` por transação.
- O papel `app_system` (BYPASSRLS) fica restrito a login, webhooks e Super Admin, sempre auditado.
- JWT curto (15 min) em memória + refresh token opaco, rotativo e com detecção de reuso, em cookie `httpOnly` `SameSite=Strict`.
- MFA (TOTP) obrigatório para Super Admin. Credenciais de integrações cifradas com AES-256-GCM.
- O teste de isolamento roda no CI (`packages/database/test/rls.integration.test.ts`).

## Desenvolvimento local

Requisitos: Node 22+, pnpm 9 (`corepack enable`) e Docker.

```bash
cp .env.example .env
pnpm install
pnpm dev:infra                          # postgres, redis, minio, evolution
pnpm --filter @lead/database build
pnpm db:migrate && pnpm db:setup && pnpm db:seed
pnpm --filter @lead/tracker build
pnpm dev:api    # http://localhost:3001
pnpm dev:worker
pnpm dev:web    # http://localhost:3000
```

Use `dotenv` ou exporte as variáveis do `.env` no seu shell antes de rodar os comandos `db:*` e `dev:*`.

## Testes

```bash
pnpm -r run build
pnpm -r run test                        # unitários
RUN_DB_TESTS=1 pnpm --filter @lead/database test   # isolamento RLS (requer Postgres migrado)
RUN_DB_TESTS=1 pnpm --filter @lead/worker test     # pipeline clique → mensagem → lead → atribuição → conversões
```

O CI (`.github/workflows/ci.yml`) sobe um PostgreSQL, aplica as migrações e o `setup-roles` e roda os dois testes de integração.
