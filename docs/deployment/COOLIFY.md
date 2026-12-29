# Instalação no Coolify

Este guia leva a plataforma do repositório Git até produção num servidor com **Coolify v4**.

## 1. Pré-requisitos

| Item | Recomendação |
|---|---|
| VPS | 4 vCPU, 8 GB RAM, 160 GB NVMe, Ubuntu Server LTS (o Coolify usa ~1–1,5 GB) |
| Coolify | v4 instalado (`curl -fsSL https://cdn.coollabs.io/coolify/install.sh \| bash`) |
| DNS | Registros **A** apontando para a VPS: `app.seudominio.com.br`, `api.seudominio.com.br` e (opcional) `cdn.seudominio.com.br` |
| Repositório | Este projeto num repositório Git privado (GitHub, GitLab ou Gitea) |
| Bucket externo | S3 fora da VPS para backups (Backblaze B2, Cloudflare R2, AWS S3, Wasabi…) |

## 2. Criar o recurso

1. No Coolify: **Projects → (seu projeto) → Environment `production` → + New → Private Repository** (via GitHub App ou deploy key).
2. Branch: `main`. **Build Pack: `Docker Compose`**. Arquivo: `/docker-compose.yml`.
3. Salve. O Coolify lê o compose e lista os serviços: `postgres`, `redis`, `minio`, `evolution`, `migrate`, `api`, `worker`, `web` e `backup`.

## 3. Domínios (somente `web` e `api`)

Na tela do recurso, em cada serviço:

| Serviço | Domínio (campo *Domains*) |
|---|---|
| `web` | `https://app.seudominio.com.br:3000` |
| `api` | `https://api.seudominio.com.br:3001,https://cdn.seudominio.com.br:3001` |

O sufixo `:3000`/`:3001` indica a porta interna do container. O SSL (Let's Encrypt) é emitido automaticamente pelo proxy do Coolify.
**Não** atribua domínio a `postgres`, `redis`, `minio`, `evolution`, `migrate` ou `backup`.

## 4. Variáveis de ambiente

Os segredos `SERVICE_PASSWORD_*` / `SERVICE_USER_*` são **gerados pelo Coolify** no primeiro deploy e ficam visíveis na aba *Environment Variables*. Defina manualmente:

| Variável | Exemplo | Obrigatória |
|---|---|---|
| `APP_URL` | `https://app.seudominio.com.br` | sim |
| `API_PUBLIC_URL` | `https://api.seudominio.com.br` | sim |
| `SUPERADMIN_EMAIL` | `voce@empresa.com.br` | sim (primeiro deploy) |
| `SUPERADMIN_PASSWORD` | senha forte, 12+ caracteres | sim (primeiro deploy) |
| `META_APP_SECRET` | segredo do app Meta | para a Cloud API |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY`, `BACKUP_S3_REGION` | — | recomendado |
| `SENTRY_DSN` | — | opcional |
| `EVOLUTION_IMAGE` | `evoapicloud/evolution-api:v2.x.y` | recomendado fixar |

> ⚠️ **Copie para um cofre de senhas, fora do servidor:** `SERVICE_PASSWORD_64_ENCRYPTION` (sem ela as credenciais salvas não podem ser lidas) e `SERVICE_PASSWORD_64_BACKUP` (sem ela os backups não podem ser restaurados).

Depois do primeiro login, você pode apagar `SUPERADMIN_PASSWORD`: o seed só cria o Super Admin se o e-mail ainda não existir.

## 5. Deploy

Clique em **Deploy**. Ordem de subida:

1. `postgres`, `redis`, `minio` ficam *healthy*;
2. `migrate` aplica as migrações, cria os papéis `app_user`/`app_system` com RLS, faz o seed e **encerra** (isso é esperado);
3. `api`, `worker`, `web`, `evolution` e `backup` sobem.

Confira em `https://api.seudominio.com.br/api/v1/health` → `{"status":"ok",...}`.

## 6. Primeiro acesso

1. Entre em `https://app.seudominio.com.br/login` com o Super Admin.
2. **Configurações → Meu perfil → Ativar MFA** (obrigatório para funções administrativas).
3. **Empresas → Nova empresa**: cadastre a empresa e o usuário proprietário dela.

## 7. Conectar WhatsApp

### 7.1 Por QR Code (Evolution API)

1. Entre na empresa → **Integrações → WhatsApp → Conectar via QR Code**.
2. No celular: **WhatsApp → Aparelhos conectados → Conectar aparelho** e leia o QR Code. O QR se renova sozinho (~40s).
3. O status muda para **Conectado** em tempo real.

> ⚠️ Conexão **não oficial**. Pode levar ao bloqueio do número. Não use para disparos em massa. Para volume alto, use a Cloud API.

A Evolution não tem domínio público: a API fala com ela por `http://evolution:8080`, e ela entrega os webhooks em `http://api:3001`, tudo dentro da rede do Docker.

### 7.2 Cloud API oficial

1. No app Meta (developers.facebook.com) → WhatsApp → Configuração → Webhook:
   - URL de callback: `https://api.seudominio.com.br/api/v1/webhooks/whatsapp`
   - Token de verificação: o valor de `SERVICE_PASSWORD_METAVERIFY` (aba Environment Variables do Coolify)
   - Assine o campo **messages**.
2. Defina `META_APP_SECRET` no Coolify e faça redeploy.
3. Na plataforma: **Integrações → WhatsApp → Conectar Cloud API** com `phone_number_id`, `WABA ID` e o token de usuário do sistema.

## 8. Instalar o rastreador nos sites

**Rastreamento → Novo site**, depois copie o snippet para o `<head>` do site:

```html
<script src="https://cdn.seudominio.com.br/tracker.min.js" data-site-id="st_xxxxxxxx" async></script>
```

Para gestão de consentimento (modo `REQUIRED`), chame `window.leadPlatform.consent(true)` quando o visitante aceitar.

## 9. Backups

Com as variáveis `BACKUP_S3_*` definidas, o serviço `backup` roda diariamente às 04:00 UTC (`BACKUP_CRON`).

- Listar backups: no Coolify, abra o terminal do container `backup` e rode `restore.sh`
- Restaurar: pare `api` e `worker`, rode `restore.sh db-AAAAMMDDTHHMMSSZ.dump.enc` e depois **redeploy** (o `migrate` reaplica papéis e permissões).
- **Teste a restauração todo mês** num ambiente de homologação.

## 10. Homologação e desenvolvimento

- Crie o environment **staging** no mesmo projeto do Coolify apontando para a branch `develop`, com domínios próprios (`app.staging…`, `api.staging…`). Cada environment tem banco, volumes e segredos próprios.
- Com 8 GB de RAM, prefira homologação numa VPS separada (veja a brecha A16 em `docs/ANALISE-DE-ESCOPO.md`).
- Deploy automático: no GitHub, crie os secrets `COOLIFY_WEBHOOK_URL` (Deploy Webhook do recurso) e `COOLIFY_TOKEN` (API token do Coolify). O workflow `.github/workflows/ci.yml` faz build, testes (incluindo o isolamento por RLS) e então dispara o deploy.

## 11. Solução de problemas

| Sintoma | Causa provável |
|---|---|
| `api` reinicia com "Configuração inválida da API" | Falta `APP_URL` ou `API_PUBLIC_URL` |
| `migrate` falha em `setup-roles` | Senha `SERVICE_PASSWORD_APPDB`/`SYSTEMDB` ausente; rode o deploy de novo |
| QR Code não aparece | `evolution` ainda iniciando, ou `EVOLUTION_IMAGE` inválida: veja os logs do serviço |
| Webhook da Meta retorna 401 | `META_APP_SECRET` errado |
| Tracker retorna 403 "Origem não autorizada" | Domínio do site diferente do cadastrado: adicione em *Domínios permitidos* |
| Redis com erro de memória | Aumente a RAM; a política `noeviction` é obrigatória para as filas |
