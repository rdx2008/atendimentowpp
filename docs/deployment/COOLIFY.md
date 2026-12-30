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
   - **Public Repository**: cole `https://github.com/rdx2008/atendimentowpp`. Funciona, mas sem deploy automático no push (use o webhook da seção 13).
3. Branch: `main`. **Build Pack: `Docker Compose`**. Arquivo: `/docker-compose.yml`.
4. Salve. O Coolify lê o compose e lista os serviços: `postgres`, `redis`, `minio`, `migrate`, `api`, `worker`, `web` e `backup`. A Evolution API **não** faz parte da stack: o sistema usa a sua instalação já existente.

## 3. O que já vem pronto (não precisa configurar)

| Item | Como é resolvido |
|---|---|
| Senhas do banco, Redis, MinIO, JWT, criptografia e backup | Variáveis `SERVICE_PASSWORD_*` / `SERVICE_USER_*`, geradas pelo Coolify no primeiro deploy e mantidas nos seguintes |
| Domínios de `web` e `api` | `SERVICE_URL_WEB_3000` e `SERVICE_URL_API_3001`: o Coolify gera um endereço para cada serviço (sslip.io, ou o domínio curinga do servidor, se configurado) |
| `APP_URL`, `API_PUBLIC_URL`, `PUBLIC_API_URL` | Derivadas automaticamente desses domínios |
| Banco de dados | O serviço `migrate` aplica as migrações, cria os papéis `app_user`/`app_system` com RLS e faz o seed a **cada deploy** (é idempotente) |
| Senha inicial do Super Admin | `SERVICE_PASSWORD_SUPERADMIN`, gerada pelo Coolify |
| Cookie seguro | Ligado sozinho quando o endereço do painel é `https://` |

## 4. Variáveis obrigatórias

Na aba **Environment Variables**, preencha as três abaixo. O Coolify as destaca e **não deixa fazer o deploy** enquanto alguma estiver vazia.

| Variável | O que colocar |
|---|---|
| `SUPERADMIN_EMAIL` | O seu e-mail de administrador |
| `EVOLUTION_API_URL` | Endereço da sua Evolution API, ex.: `https://evolution.seudominio.com.br` (sem barra no final) |
| `EVOLUTION_API_KEY` | A chave global da sua Evolution (variável `AUTHENTICATION_API_KEY` dela) |

**Requisitos da sua Evolution:**

- Versão **2.x** (a integração usa as rotas da v2; testada com a v2.3.8).
- `DATABASE_SAVE_DATA_NEW_MESSAGE=true`: sem isso, as fotos, áudios e documentos recebidos não podem ser baixados.
- `WEBHOOK_GLOBAL_ENABLED=false` (recomendado): a plataforma configura um webhook próprio em cada instância que cria. Com o global ligado, as mensagens também vão para o outro destino.
- Ela precisa conseguir acessar o domínio público da `api`, porque é para lá que envia os webhooks (`<domínio da api>/api/v1/webhooks/evolution/<token secreto>`). Se ela estiver na mesma rede Docker da stack e você preferir o caminho interno, defina `EVOLUTION_WEBHOOK_BASE_URL` com o endereço interno da `api`.

As instâncias criadas pela plataforma têm nome `lp_…`, então não se misturam com as que você já tem.

Depois do primeiro deploy, a senha de login está em `SERVICE_PASSWORD_SUPERADMIN` na mesma aba. Troque-a no primeiro acesso.

### Usar o seu próprio domínio (recomendado)

Crie registros **A** apontando para a VPS (`app.seudominio.com.br` e `api.seudominio.com.br`). Em seguida, na tela do recurso, troque o domínio em cada serviço e faça **Redeploy**:

| Serviço | Domínio (campo *Domains*) |
|---|---|
| `web` | `https://app.seudominio.com.br` |
| `api` | `https://api.seudominio.com.br` |

O SSL (Let's Encrypt) é emitido pelo proxy do Coolify, e as URLs internas acompanham o novo domínio. **Não** atribua domínio a `postgres`, `redis`, `minio`, `migrate` ou `backup`.

> Se algum serviço aparecer sem domínio depois de salvar (versões antigas do Coolify), preencha os domínios acima manualmente.

### Opcionais

| Variável | Para quê |
|---|---|
| `META_APP_SECRET` | WhatsApp Cloud API oficial e login com Facebook (seção 10) |
| `META_APP_ID`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_ADS_DEVELOPER_TOKEN` | Botões "Conectar com Facebook/Google" para contas de anúncio (seção 10) |
| `GOOGLE_ADS_API_VERSION`, `META_GRAPH_VERSION` | Versões das APIs (padrão `v26` e `v27.0`). Atualize quando o Google/Meta anunciarem a desativação da versão em uso |
| `BACKUP_S3_BUCKET`, `BACKUP_S3_ENDPOINT`, `BACKUP_S3_ACCESS_KEY`, `BACKUP_S3_SECRET_KEY`, `BACKUP_S3_REGION` | Backup diário fora da VPS (recomendado) |
| `EVOLUTION_WEBHOOK_BASE_URL` | Endereço que a Evolution usa para chamar a `api` (padrão: o domínio público da `api`) |
| `MINIO_IMAGE` | Imagem S3 interna (padrão `pgsty/minio`, fork da MinIO) |
| `SENTRY_DSN` | Monitoramento de erros |

> ⚠️ **Copie para um cofre de senhas, fora do servidor:** `SERVICE_PASSWORD_64_ENCRYPTION` (sem ela as credenciais salvas não podem ser lidas) e `SERVICE_PASSWORD_64_BACKUP` (sem ela os backups não podem ser restaurados).

## 5. Deploy

Clique em **Deploy**. Ordem de subida:

1. `postgres`, `redis`, `minio` ficam *healthy*;
2. `migrate` aplica as migrações, cria os papéis `app_user`/`app_system` com RLS, faz o seed e **encerra** (isso é esperado);
3. `api`, `worker`, `web` e `backup` sobem.

Confira em `<domínio da api>/api/v1/health` → `{"status":"ok",...}`.

## 6. Primeiro acesso

1. Entre em `<domínio do web>/login` com `SUPERADMIN_EMAIL` e a senha de `SERVICE_PASSWORD_SUPERADMIN`, e troque a senha em **Configurações → Meu perfil**.
2. **Configurações → Meu perfil → Ativar MFA** (obrigatório para funções administrativas).
3. **Empresas → Nova empresa**: cadastre a empresa e o usuário proprietário dela.

## 7. Conectar WhatsApp

### 7.1 Por QR Code ou código de pareamento (Evolution API)

1. Entre na empresa → **Integrações → WhatsApp → Conectar** (Evolution) e escolha a forma:
   - **QR Code:** no celular, **WhatsApp → Aparelhos conectados → Conectar aparelho** e leia o QR Code. Ele se renova sozinho (~40 s).
   - **Código de pareamento** (sem câmera, útil quando o celular está longe do computador): informe o número do WhatsApp com DDD. A plataforma mostra um código de 8 caracteres. No celular: **WhatsApp → Aparelhos conectados → Conectar aparelho → Conectar com número de telefone** e digite o código. O código vale cerca de 1 minuto; use **Gerar novo código** se expirar.
2. O status muda para **Conectado** em tempo real.

> O código de pareamento só funciona no número informado. Se o WhatsApp recusar, confira o número (com o 9º dígito) ou use o QR Code.

> ⚠️ Conexão **não oficial**. Pode levar ao bloqueio do número. Não use para disparos em massa. Para volume alto, use a Cloud API.

A plataforma fala com a sua Evolution por `EVOLUTION_API_URL`, e ela entrega os webhooks no domínio da `api`, numa URL com um token secreto por número.

### 7.2 Cloud API oficial

1. No app Meta (developers.facebook.com) → WhatsApp → Configuração → Webhook:
   - URL de callback: `https://api.seudominio.com.br/api/v1/webhooks/whatsapp`
   - Token de verificação: o valor de `SERVICE_PASSWORD_METAVERIFY` (aba Environment Variables do Coolify)
   - Assine o campo **messages**.
2. Defina `META_APP_SECRET` no Coolify e faça redeploy.
3. Na plataforma: **Integrações → WhatsApp → Conectar Cloud API** com `phone_number_id`, `WABA ID` e o token de usuário do sistema.

## 8. E-mail (SMTP)

Com o SMTP configurado, a plataforma envia:
- **Redefinição de senha** ("Esqueci minha senha" na tela de login; link válido por 1 hora, uso único);
- **Convites**: ao adicionar um membro (ou criar uma empresa) sem senha, a pessoa recebe um link para definir a própria senha (válido por 7 dias; dá para reenviar);
- **Alertas** de monitoramento e de conversões rejeitadas para proprietários e admins (no máximo um por problema a cada 6 horas; cada empresa pode desligar em **Configurações → Notificações**).

Sem SMTP, nada disso é enviado: o admin continua definindo a senha inicial dos usuários.

Defina no Coolify e faça **Redeploy**:

| Variável | Exemplo |
|---|---|
| `SMTP_HOST` | `smtp-relay.brevo.com`, `email-smtp.us-east-1.amazonaws.com`, `smtp.gmail.com` |
| `SMTP_PORT` | `587` (STARTTLS) ou `465` (TLS direto) |
| `SMTP_USER` / `SMTP_PASSWORD` | usuário e senha/chave SMTP do provedor |
| `SMTP_FROM` | `Sua Plataforma <no-reply@seudominio.com.br>` |
| `PLATFORM_NAME` | nome exibido nos e-mails e no app autenticador (padrão `Lead Platform`) |
| `SMTP_SECURE` | deixe vazio (automático: TLS direto na 465; STARTTLS **obrigatório** na 587 quando há usuário/senha). `none` desliga a exigência de TLS — só para um relay local confiável |

Dicas:
- Use um provedor transacional (Brevo, Amazon SES, Resend, Postmark, Mailgun) e configure **SPF, DKIM e DMARC** do domínio do remetente; sem isso, os e-mails caem no spam.
- Gmail/Google Workspace: use uma **senha de app** (com verificação em 2 etapas ativa); há limite diário de envio.
- Depois do deploy, teste em **Configurações → Notificações → Enviar e-mail de teste**.

## 9. Instalar o rastreador nos sites

**Rastreamento → Novo site**, depois copie o snippet para o `<head>` do site:

```html
<script src="https://api.seudominio.com.br/tracker.min.js" data-site-id="st_xxxxxxxx" async></script>
```

Para gestão de consentimento (modo `REQUIRED`), chame `window.leadPlatform.consent(true)` quando o visitante aceitar.

## 10. Login com Google e Facebook para contas de anúncio

Com isso configurado, cada empresa conecta o Google Ads e o Meta Ads clicando em **Conectar com Google** / **Conectar com Facebook** em **Integrações → Anúncios**, sem copiar tokens. A configuração abaixo é feita **uma única vez, por você**, para a plataforma inteira. Sem ela, os botões aparecem desativados e continua disponível a conexão manual (avançado).

### 10.1 Google Ads

1. **Developer token** (obrigatório para qualquer uso da API do Google Ads):
   - Crie (ou use) uma **conta de administrador (MCC)** do Google Ads em ads.google.com.
   - Na MCC: **Administrador → Central de API** → copie o *developer token* e solicite o acesso **Basic Access** (formulário do Google; leva alguns dias). Até a aprovação, o token só funciona com **contas de teste**.
2. **App OAuth** em console.cloud.google.com:
   - Crie um projeto e ative a **Google Ads API** (APIs e serviços → Biblioteca).
   - **Tela de consentimento OAuth**: tipo *Externo*, nome da plataforma, e-mail de suporte, domínio do painel e links de política de privacidade/termos. Adicione o escopo `https://www.googleapis.com/auth/adwords`.
   - **Credenciais → Criar credenciais → ID do cliente OAuth → Aplicativo da Web**. Em *URIs de redirecionamento autorizados*, cole a URL mostrada no painel (Integrações → Anúncios, visível para o Super Admin), que é `<domínio da api>/api/v1/ad-oauth/google/callback`.
   - Publique o app e solicite a **verificação do Google** (o escopo do Google Ads é sensível). Enquanto não for verificado, os usuários veem o aviso "app não verificado" e há limite de 100 usuários.
3. No Coolify, defina e faça **Redeploy**: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_ADS_DEVELOPER_TOKEN`.

Ao conectar, a plataforma lista as contas acessíveis pelo login (incluindo as contas-clientes de uma MCC) e a empresa escolhe quais usar. Na aba **Destinos de conversão**, as ações de conversão da conta aparecem para escolha; só ações do tipo **Importação de cliques** recebem as conversões enviadas.

### 10.2 Meta Ads

1. Em developers.facebook.com → **Meus apps → Criar app** → tipo **Empresa**, vinculado ao seu Business Manager.
2. Adicione o produto **Login do Facebook para Empresas** (ou Login do Facebook) e, em *URIs de redirecionamento do OAuth válidos*, cole `<domínio da api>/api/v1/ad-oauth/meta/callback`.
3. Em **Configurações do app → Básico**: copie o *ID do app* e a *Chave secreta*; preencha domínio, política de privacidade e termos. Recomendado: ative **Exigir chave secreta do app** (a plataforma já envia o `appsecret_proof`).
4. Solicite no **App Review** a permissão `ads_read` (Acesso Avançado) e faça a **Verificação da empresa**. Antes disso, só administradores/testadores do app conseguem conectar.
5. No Coolify, defina e faça **Redeploy**: `META_APP_ID` e `META_APP_SECRET` (a mesma chave secreta usada na assinatura dos webhooks da Cloud API, se for o mesmo app).

> O acesso obtido pelo login com Facebook dura cerca de **60 dias**. O painel avisa quando está perto de expirar; basta clicar em **Reconectar**.

## 11. Domínio próprio de uma empresa (opcional)

Cada empresa pode, se quiser, acessar o painel por um endereço dela (ex.: `painel.empresa.com.br`), com o logo e a cor da marca. Quem não configurar continua usando o endereço principal.

1. **A empresa** (proprietário ou admin) abre **Configurações → Marca e domínio**, informa o domínio e cria no DNS dela dois registros, com os valores exatos mostrados na tela:
   - **TXT** `_leadplatform.<domínio>` com o token da empresa: comprova que o domínio é dela (sem isso, outra empresa poderia reivindicar um endereço que já aponta para a plataforma);
   - **CNAME** apontando para o domínio do painel (ou **A** para o IP do servidor).
2. A plataforma verifica o DNS sozinha a cada 5 minutos. Quando os dois registros estiverem corretos, o status muda para **Aguardando ativação no servidor**. Só domínios nesse estado (ou ativos) entram na lista do passo 3.
3. **Você** (Super Admin) abre **Empresas → Domínios próprios** e copia a lista pronta de domínios. No Coolify, cole essa lista no campo **Domains** do serviço `web` e faça **Redeploy**. O Coolify emite o certificado SSL de cada domínio.
4. Clique em **Verificar**. A plataforma acessa `https://<domínio>/api/v1/branding/verify` e, se a resposta vier dela mesma, marca o domínio como **Ativo**.

Com o domínio ativo:
- a tela de login mostra o logo e a cor da empresa;
- só os usuários daquela empresa entram por ele, e a troca de empresa fica desabilitada;
- o endereço principal continua funcionando normalmente.

> O redeploy reinicia os serviços da stack por alguns segundos: prefira ativar domínios novos em horário de pouco uso. Logo e cor podem ser usados sem domínio próprio.

## 12. Backups

Com as variáveis `BACKUP_S3_*` definidas, o serviço `backup` roda diariamente às 04:00 UTC (`BACKUP_CRON`).

- Listar backups: no Coolify, abra o terminal do container `backup` e rode `restore.sh`
- Restaurar: pare `api` e `worker`, rode `restore.sh db-AAAAMMDDTHHMMSSZ.dump.enc` e depois **redeploy** (o `migrate` reaplica papéis e permissões).
- **Teste a restauração todo mês** num ambiente de homologação.

## 13. Homologação e desenvolvimento

- Crie o environment **staging** no mesmo projeto do Coolify apontando para a branch `develop`, com domínios próprios (`app.staging…`, `api.staging…`). Cada environment tem banco, volumes e segredos próprios.
- Com 8 GB de RAM, prefira homologação numa VPS separada (veja a brecha A16 em `docs/ANALISE-DE-ESCOPO.md`).
- Deploy automático, escolha **um** dos dois:
  - **GitHub App do Coolify** (mais simples): cada `git push` na `main` dispara o deploy.
  - **Depois do CI** (mais seguro): desligue o *Auto Deploy* no Coolify e crie no GitHub os secrets `COOLIFY_WEBHOOK_URL` (Deploy Webhook do recurso) e `COOLIFY_TOKEN` (API token do Coolify). O workflow `.github/workflows/ci.yml` faz build, testes (incluindo o isolamento por RLS), sobe a stack completa do `docker-compose.yml` para testá-la e só então dispara o deploy.

## 14. Solução de problemas

| Sintoma | Causa provável |
|---|---|
| `api` reinicia com "Configuração inválida da API" | O serviço `web` ou `api` ficou sem domínio: preencha em *Domains* e faça redeploy |
| Login não mantém a sessão | Painel em `http://` com `COOKIE_SECURE=true` forçado: remova a variável ou use `https://` |
| `migrate` falha em `setup-roles` | Senha `SERVICE_PASSWORD_APPDB`/`SYSTEMDB` ausente; rode o deploy de novo |
| QR Code não aparece | `EVOLUTION_API_URL` ou `EVOLUTION_API_KEY` errados, ou a sua Evolution está fora do ar: veja os logs da `api` |
| QR lido, mas o status não muda / mensagens não chegam | A sua Evolution não alcança o domínio da `api`: teste o acesso de dentro dela ou ajuste `EVOLUTION_WEBHOOK_BASE_URL` |
| Mídias recebidas não abrem | `DATABASE_SAVE_DATA_NEW_MESSAGE` desligado na sua Evolution |
| E-mails não chegam | `SMTP_HOST`/credenciais errados (veja os logs do `worker`), ou caindo no spam por falta de SPF/DKIM |
| Convidado não consegue entrar | O convite expirou (7 dias): reenvie em Configurações → Membros |
| Domínio próprio fica em "Aguardando DNS" | O CNAME/A ainda não propagou ou aponta para outro lugar: confira o valor mostrado na tela |
| "Conectar com Google" volta com erro ao concluir | Developer token sem *Basic Access* lendo conta real, ou URI de redirecionamento diferente da cadastrada no Google Cloud |
| "Conectar com Facebook" não lista contas | O usuário não tem acesso às contas no Business Manager, ou o app ainda não tem `ads_read` aprovado |
| Domínio fica em "Aguardando ativação" | O domínio ainda não está no campo *Domains* do serviço `web` no Coolify, ou falta o redeploy |
| Webhook da Meta retorna 401 | `META_APP_SECRET` errado |
| Tracker retorna 403 "Origem não autorizada" | Domínio do site diferente do cadastrado: adicione em *Domínios permitidos* |
| Redis com erro de memória | Aumente a RAM; a política `noeviction` é obrigatória para as filas |
