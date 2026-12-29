# Instalação no Coolify

Este guia leva a plataforma do repositório Git até produção num servidor com **Coolify v4**.

## 1. Pré-requisitos

| Item | Recomendação |
|---|---|
| VPS | 4 vCPU, 8 GB RAM, 160 GB NVMe, Ubuntu Server LTS (o Coolify usa ~1–1,5 GB) |
| Coolify | v4 instalado (`curl -fsSL https://cdn.coollabs.io/coolify/install.sh \| bash`) |
| DNS (opcional) | Registros **A** para a VPS: `app.seudominio.com.br` e `api.seudominio.com.br`. Sem eles, o Coolify gera endereços sslip.io |
| Repositório | `github.com/rdx2008/atendimentowpp` |
| Bucket externo | S3 fora da VPS para backups (Backblaze B2, Cloudflare R2, AWS S3, Wasabi…) |

## 2. Criar o recurso

1. No Coolify: **Projects → (seu projeto) → Environment `production` → + New**.
2. Origem do código:
   - **GitHub App** (recomendado): conecte a conta `rdx2008` e escolha o repositório `atendimentowpp`. Com isso o Coolify **faz deploy sozinho a cada `git push`** na branch `main` (opção *Auto Deploy*, ligada por padrão).
   - **Public Repository**: cole `https://github.com/rdx2008/atendimentowpp`. Funciona, mas sem deploy automático no push (use o webhook da seção 10).
3. Branch: `main`. **Build Pack: `Docker Compose`**. Arquivo: `/docker-compose.yml`.
4. Salve. O Coolify lê o compose e lista os serviços: `postgres`, `redis`, `minio`, `evolution`, `migrate`, `api`, `worker`, `web` e `backup`.

## 3. O que já vem pronto (não precisa configurar)

| Item | Como é resolvido |
|---|---|
| Senhas do banco, Redis, MinIO, Evolution, JWT, criptografia e backup | Variáveis `SERVICE_PASSWORD_*` / `SERVICE_USER_*`, geradas pelo Coolify no primeiro deploy e mantidas nos seguintes |
| Domínios de `web` e `api` | `SERVICE_URL_WEB_3000` e `SERVICE_URL_API_3001`: o Coolify gera um endereço para cada serviço (sslip.io, ou o domínio curinga do servidor, se configurado) |
| `APP_URL`, `API_PUBLIC_URL`, `PUBLIC_API_URL` | Derivadas automaticamente desses domínios |
| Banco de dados | O serviço `migrate` aplica as migrações, cria os papéis `app_user`/`app_system` com RLS e faz o seed a **cada deploy** (é idempotente) |
| Senha inicial do Super Admin | `SERVICE_PASSWORD_SUPERADMIN`, gerada pelo Coolify |
| Cookie seguro | Ligado sozinho quando o endereço do painel é `https://` |

## 4. Única variável obrigatória

Na aba **Environment Variables**, preencha **`SUPERADMIN_EMAIL`** (o seu e-mail de administrador). O Coolify destaca essa variável e **não deixa fazer o deploy** enquanto ela estiver vazia.

Depois do primeiro deploy, a senha de login está em `SERVICE_PASSWORD_SUPERADMIN` na mesma aba. Troque-a no primeiro acesso.

### Usar o seu próprio domínio (recomendado)

Crie registros **A** apontando para a VPS (`app.seudominio.com.br` e `api.seudominio.com.br`). Em seguida, na tela do recurso, troque o domínio em cada serviço e faça **Redeploy**:

| Serviço | Domínio (campo *Domains*) |
|---|---|
| `web` | `https://app.seudominio.com.br` |
| `api` | `https://api.seudominio.com.br` |

O SSL (Let's Encrypt) é emitido pelo proxy do Coolify, e as URLs internas acompanham o novo domínio. **Não** atribua domínio a `postgres`, `redis`, `minio`, `evolution`, `migrate` ou `backup`.

> Se algum serviço aparecer sem domínio depois de salvar (versões antigas do Coolify), preencha os domínios acima manualmente.

### Opcionais

| Variável | Para quê |
|---|---|
| `META_APP_SECRET` | WhatsApp Cloud API oficial |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY`, `BACKUP_S3_REGION` | Backup diário fora da VPS (recomendado) |
| `EVOLUTION_IMAGE` | Versão da Evolution (padrão `evoapicloud/evolution-api:v2.3.8`) |
| `MINIO_IMAGE` | Imagem S3 interna (padrão `pgsty/minio`, fork da MinIO) |
| `SENTRY_DSN` | Monitoramento de erros |

> ⚠️ **Copie para um cofre de senhas, fora do servidor:** `SERVICE_PASSWORD_64_ENCRYPTION` (sem ela as credenciais salvas não podem ser lidas) e `SERVICE_PASSWORD_64_BACKUP` (sem ela os backups não podem ser restaurados).

## 5. Deploy

Clique em **Deploy**. Ordem de subida:

1. `postgres`, `redis`, `minio` ficam *healthy*;
2. `migrate` aplica as migrações, cria os papéis `app_user`/`app_system` com RLS, faz o seed e **encerra** (isso é esperado);
3. `api`, `worker`, `web`, `evolution` e `backup` sobem.

Confira em `<domínio da api>/api/v1/health` → `{"status":"ok",...}`.

## 6. Primeiro acesso

1. Entre em `<domínio do web>/login` com `SUPERADMIN_EMAIL` e a senha de `SERVICE_PASSWORD_SUPERADMIN`, e troque a senha em **Configurações → Meu perfil**.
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
<script src="https://api.seudominio.com.br/tracker.min.js" data-site-id="st_xxxxxxxx" async></script>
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
- Deploy automático, escolha **um** dos dois:
  - **GitHub App do Coolify** (mais simples): cada `git push` na `main` dispara o deploy.
  - **Depois do CI** (mais seguro): desligue o *Auto Deploy* no Coolify e crie no GitHub os secrets `COOLIFY_WEBHOOK_URL` (Deploy Webhook do recurso) e `COOLIFY_TOKEN` (API token do Coolify). O workflow `.github/workflows/ci.yml` faz build, testes (incluindo o isolamento por RLS), sobe a stack completa do `docker-compose.yml` para testá-la e só então dispara o deploy.

## 11. Solução de problemas

| Sintoma | Causa provável |
|---|---|
| `api` reinicia com "Configuração inválida da API" | O serviço `web` ou `api` ficou sem domínio: preencha em *Domains* e faça redeploy |
| Login não mantém a sessão | Painel em `http://` com `COOKIE_SECURE=true` forçado: remova a variável ou use `https://` |
| `migrate` falha em `setup-roles` | Senha `SERVICE_PASSWORD_APPDB`/`SYSTEMDB` ausente; rode o deploy de novo |
| QR Code não aparece | `evolution` ainda iniciando, ou `EVOLUTION_IMAGE` inválida: veja os logs do serviço |
| Webhook da Meta retorna 401 | `META_APP_SECRET` errado |
| Tracker retorna 403 "Origem não autorizada" | Domínio do site diferente do cadastrado: adicione em *Domínios permitidos* |
| Redis com erro de memória | Aumente a RAM; a política `noeviction` é obrigatória para as filas |
