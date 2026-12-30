# Análise de escopo e brechas da especificação v1.1

**Documento analisado:** Especificação Técnica e Arquitetura — Plataforma SaaS de Leads, WhatsApp e Inteligência de Conversões (v1.1)
**Alvo de implantação:** Coolify (VPS própria)
**Acréscimo solicitado:** conexão de WhatsApp por QR Code via Evolution API

Legenda de severidade: **Crítica** (bloqueia produção ou gera risco legal/segurança), **Alta** (compromete um critério de aceitação), **Média** (gera retrabalho ou dados ruins), **Baixa** (melhoria).
Legenda de status: ✅ resolvido no código · ⚠️ mitigado parcialmente · ⏳ pendente (decisão ou fase futura).

---

## 1. Resumo executivo

A especificação é sólida na visão de produto e na escolha da stack, mas tem **lacunas estruturais em quatro pontos**: (1) infraestrutura incompatível com o Coolify, (2) modelo de dados sem tabelas que os próprios dashboards exigem, (3) mecanismos de segurança citados mas não definidos (RLS, segredos, assinatura do tracker) e (4) integrações com plataformas de terceiros que têm pré-requisitos comerciais e técnicos não mencionados (Tech Provider da Meta, developer token do Google, regras de janela e hashing).

Foram identificadas **45 brechas** (9 críticas, 18 altas, 15 médias, 3 baixas). **36 foram resolvidas ou mitigadas diretamente no código entregue**. As **9 restantes** (marcadas ⏳) dependem de decisão de negócio, aprovação de terceiros ou de uma fase posterior. Além delas, a seção 5 lista os pré-requisitos externos de itens já implementados.

O maior risco novo vem do acréscimo pedido: **a conexão por QR Code (Evolution API) é não oficial** e pode levar ao bloqueio do número pela Meta (brecha C2).

---

## 2. Brechas críticas

| # | Brecha | O que a especificação diz | Problema | Status / solução |
|---|---|---|---|---|
| C1 | **Proxy e SSL em conflito com o Coolify** | Nginx + Let's Encrypt na VPS | O Coolify já opera Traefik/Caddy com ACME nas portas 80/443. Um Nginx adicional disputa portas e cria proxy duplo. | ✅ Nginx removido. Serviços só expõem portas internas; domínios e SSL ficam no Coolify. `postgres`, `redis`, `minio` e `evolution` não têm domínio público. |
| C2 | **WhatsApp por QR Code é não oficial** | "Multi-WhatsApp com arquitetura híbrida"; 6.3 exige "legalidade" para novos provedores | A Evolution API usa o protocolo do WhatsApp Web (Baileys). Isso viola os Termos do WhatsApp, pode **banir o número**, quebra quando a Meta muda o protocolo e não tem templates nem janela oficial. | ⚠️ Provedor isolado atrás da interface comum. Usa a Evolution já existente do cliente (`EVOLUTION_API_URL`), com token de 256 bits por número na URL do webhook. A UI mostra o aviso de risco. O envio tem limitador. **Decisão de negócio pendente:** usar só para volume baixo e atendimento humano, nunca para disparo em massa; recomendar a Cloud API aos clientes de maior volume. |
| C3 | **Cloud API multiempresa exige ser Tech Provider** | "Provedor principal: Cloud API" | Para conectar números de vários clientes, a plataforma precisa de um app Meta verificado (Business Verification, App Review e idealmente Embedded Signup). O webhook é **um só por app**, e não um por cliente. | ⚠️ Roteamento por `phone_number_id`, com unicidade global. Validação de assinatura `X-Hub-Signature-256` sobre o corpo bruto. Cadastro manual de token no MVP. ⏳ O fluxo Embedded Signup e a aprovação da Meta levam semanas e precisam começar já. |
| C4 | **RLS sem desenho de implementação** | "Row Level Security como camada adicional" | Com Prisma e pool de conexões, `SET` comum vaza contexto entre requisições. O dono das tabelas ignora RLS. Um superusuário anula tudo. | ✅ Dois papéis: `app_user` (com RLS) e `app_system` (BYPASSRLS, só para webhooks, login e Super Admin). Contexto via `set_config('app.tenant_id', …, true)` dentro de cada transação. A política é reaplicada a cada deploy em toda tabela com `tenant_id`, e um teste de isolamento roda no CI. |
| C5 | **Segredos sem cofre definido** | `credentials_secret_ref` | O campo aponta para um cofre que não existe na arquitetura. | ✅ AES-256-GCM em repouso (`credentials_enc`), com rotação de chave (`ENCRYPTION_KEY_PREVIOUS`). ⚠️ **Perder a `ENCRYPTION_KEY` significa perder todas as credenciais salvas**: guarde-a fora da VPS. Evolução futura: Vault ou KMS. |
| C6 | **Correlação clique → mensagem sem mecanismo** | 5.3: "mecanismo seguro… sem expor identificadores" | Não há como passar dados do site para o WhatsApp além do texto pré-preenchido. A especificação não define nenhum mecanismo. | ✅ **Código de jornada** com 6 caracteres aleatórios, sem dados pessoais e validade de 7 dias, inserido no texto (`(ref: K7P2QX)`) e reconhecido na mensagem recebida. Sem código, um clique único nos últimos 15 minutos gera atribuição **PARCIAL**. Anúncios Click-to-WhatsApp usam o `ctwa_clid` do `referral`, que a especificação também não menciona e é a fonte mais confiável para Meta Ads. Limites: o usuário pode apagar o código; links `wa.me/message/…` não aceitam texto. |
| C7 | **Dashboards sem dado de investimento** | Seção 8: CPL, CPA e ROAS por campanha | O modelo não tem tabela de gasto: `campaigns` só guarda nome e status. | ✅ `campaign_metrics_daily` (gasto, impressões e cliques por dia), alimentada a cada 6h pelas APIs do Google Ads e da Meta. |
| C8 | **Falta mapeamento de conversões** | 7.2: destinos Google, Meta e GA4 | Nada define qual evento interno vira qual *conversion action* do Google ou qual evento da Meta. | ✅ `conversion_mappings` (evento interno → integração → nome externo), com validação do *resource name* do Google. |
| C9 | **O tracker não tem como ser "assinado"** | 10.2: rotas públicas com "assinatura" | A chave do site é pública por natureza, e um script no navegador não guarda segredo. Qualquer pessoa pode forjar eventos e cliques. | ⚠️ Origem validada contra o domínio do site, rate limit por IP, cota mensal por plano e deduplicação por `event_id`. **Regra de ouro aplicada:** nenhuma conversão vai para Google ou Meta só por evento do tracker; elas nascem de fatos do servidor (mensagem recebida, mudança de status). |

## 3. Brechas altas

| # | Brecha | Status / solução |
|---|---|---|
| A1 | `users` sem MFA, bloqueio de login e flag de Super Admin; sem tabela de refresh token | ✅ MFA TOTP (obrigatório para Super Admin), bloqueio após 5 falhas e refresh token opaco com **rotação e detecção de reuso** (revoga a família inteira). |
| A2 | Planos e limites "planejados desde o início", mas sem tabelas | ✅ `plans`, `limit_overrides`, `usage_records` e `LimitsService` (sites, números, usuários, eventos/mês). Cobrança desligada. |
| A3 | Regra de criação de lead indefinida (quando reaproveitar ou abrir outro?) | ✅ Um lead aberto por contato (índice único parcial). Contato que volta após Venda ou Perda abre um lead novo. ⏳ Confirmar a regra com o negócio (ex.: janela de reabertura). |
| A4 | Webhooks reenviados e processamento concorrente duplicam dados | ✅ `webhook_inbox` com `dedup_key`, unicidade de `provider_message_id`, *advisory lock* por contato e `INSERT … ON CONFLICT`. No PostgreSQL, um erro de unicidade aborta a transação inteira, então "tentar e capturar" não funciona. |
| A5 | Nono dígito brasileiro e endereçamento LID duplicam contatos | ✅ Telefone canônico E.164 com o 9 e `contact_identities` (wa_id alternativo, LID). |
| A6 | "Controle da janela de atendimento" sem campos no modelo | ✅ `window_expires_at`. A API bloqueia texto livre fora das 24h (Cloud API) e existe a tabela `message_templates`. ⏳ Falta o job de sincronização de templates da Meta. |
| A7 | `messages.media_url` aponta para URLs da Meta que expiram | ✅ Mídia baixada para o MinIO (bucket privado), servida por stream autenticado, com lista de tipos permitidos e limite de 16 MB. ⏳ Antivírus. |
| A8 | "Restrição de acesso às conversas" sem regra | ✅ Agente vê só as conversas atribuídas a ele e a fila; gestor vê tudo. Vale para a API e para as salas do Socket.IO. Assumir conversa é atômico. |
| A9 | Socket.IO não escala entre réplicas, e o worker não consegue emitir eventos | ✅ Adapter Redis na API e `redis-emitter` no worker. |
| A10 | Hash e base legal dos dados enviados a Meta e Google | ✅ SHA-256 com a normalização que cada plataforma exige. Modo de consentimento no tracker: `REQUIRED` não grava cookie nem envia evento antes do aceite. ⏳ Jurídico: a plataforma é **operadora** (LGPD) e precisa de DPA com cada cliente. |
| A11 | Google Ads: developer token, MCC, janela de 90 dias, versão da API | ✅ `login-customer-id`, `orderId` = event_id (dedup), cliques com mais de 90 dias ignorados, Enhanced Conversions sem gclid e versão por variável de ambiente. ✅ Fluxo OAuth ("Conectar com Google") com PKCE, listagem das contas acessíveis e das contas-clientes de MCC, e escolha das ações de conversão. Versão da API atualizada para v26 (a v21 foi desativada pelo Google). ⏳ Aprovação do developer token (Basic Access) e verificação do app OAuth. |
| A12 | Meta CAPI: janela de 7 dias e `action_source` correto | ✅ `business_messaging` + `ctwa_clid` para Click-to-WhatsApp; eventos com mais de 7 dias são ignorados. |
| A13 | GA4 Measurement Protocol não valida nada e precisa de `client_id` | ✅ O status máximo é SENT, nunca ACCEPTED (o painel diferencia). O tracker captura o `_ga`. |
| A14 | Verificação 5 (navegação automatizada) exige navegador headless | ⏳ Exige um serviço Playwright à parte (~1 GB de RAM). Hoje aparece explicitamente como `NOT_CONFIGURED`, nunca como OK falso. |
| A15 | O health check busca o domínio do cliente: risco de **SSRF** contra a rede interna | ✅ Resolução DNS com bloqueio de faixas privadas e de metadata de nuvem, revalidada a cada redirecionamento, com limite de tamanho e tempo. |
| A16 | 3 ambientes numa VPS de 8 GB, além do Coolify e da Evolution | ⏳ O Coolify consome ~1–1,5 GB, e cada número na Evolution ~100–300 MB. Recomendação: homologação em VPS separada (2 vCPU / 4 GB) ou no mesmo servidor com limites. |
| A17 | Backup "externo e criptografado", sem implementação | ✅ Serviço `backup`: `pg_dump` cifrado (AES-256 + PBKDF2) e sincronização do MinIO para S3 externo, com retenção configurável. Script de restauração incluído. ⏳ Rotina mensal de teste de restauração. |
| A18 | Auditoria sem garantia de imutabilidade | ✅ `UPDATE`/`DELETE` revogados em `audit_logs` para os papéis da aplicação. |

## 4. Brechas médias e baixas

| # | Brecha | Status |
|---|---|---|
| M1 | `POST /webhooks/meta` sem finalidade definida | ⚠️ Rota existe, valida assinatura e guarda o payload. ⏳ Definir (Lead Ads?). |
| M2 | Política de retenção sem valores | ✅ `retention_days` por empresa (padrão 730) e job diário para eventos e sessões. ⏳ O valor legal e a retenção de mensagens precisam de definição. |
| M3 | `tracking_events` crescerá muito | ⏳ Particionar por mês ao passar de ~50 milhões de linhas. |
| M4 | Safari/ITP limita a 7 dias os cookies gravados por JavaScript | ⚠️ Cookies first-party no domínio do cliente e localStorage. ⏳ Cookie de servidor via CNAME (`track.cliente.com`). |
| M5 | Funil fixo (status) ou configurável? | ⏳ Hoje são 6 etapas fixas. Pipelines configuráveis podem vir numa fase futura. |
| M6 | Etapa "Orçamento" sem entidade | ✅ Tabela `quotes`. |
| M7 | FKs polimórficas (`integration_logs`, `destination_account_id`) | ✅ `integration_type` + `integration_id` explícitos; `conversion_deliveries` com FK para `integration_configs`. |
| M8 | Sessões sem campos de origem | ✅ Origem, campanha, click ids, fbp, fbc e ga_client_id na sessão. |
| M9 | Moeda da conta de anúncio diferente da moeda da empresa | ⏳ Gasto guardado com moeda; falta conversão cambial. |
| M10 | Alteração do valor da venda depois do envio | ⏳ Exige *conversion adjustments* do Google. |
| M11 | Convite e redefinição de senha por e-mail | ✅ SMTP configurável: redefinição de senha (1 h, uso único, sem revelar contas), convites (7 dias, reenvio), alertas por e-mail com deduplicação e opção por empresa. |
| M12 | A Evolution guarda cópia das mensagens no próprio banco | ⏳ A Evolution é externa (instalação do cliente): a anonimização LGPD da plataforma não apaga as cópias guardadas lá. Definir rotina de limpeza nela. |
| M13 | Limitador de envio é global, não por número | ⏳ Criar um limitador por conta para reduzir o risco de banimento. |
| M14 | A tabela de rotas (10.1) não tem update, delete, atribuição nem LGPD | ✅ API completa (ver `apps/api/src/**/*.controller.ts`). |
| M15 | CSRF/XSS sem estratégia | ✅ Proxy de mesma origem, cookie `SameSite=Strict` + `httpOnly`, header anti-CSRF, Helmet e conteúdo renderizado como texto. |
| B1 | Fuso horário dos relatórios | ✅ Períodos interpretados no fuso da empresa. |
| B2 | Acesso do Super Admin aos dados de uma empresa | ✅ Exige MFA e registra `superadmin.tenant_access` na auditoria. |
| B3 | Fuso horário do servidor de banco não definido | ✅ Encontrado nos testes de integração: com o Postgres fora de UTC, `now()` gravava horários deslocados e quebrava as janelas de atribuição. `setup-roles` agora fixa `timezone = UTC` no banco e nos papéis. |

## 4.1 Funções adicionadas depois da análise

| Função | Situação |
|---|---|
| Etiquetas de lead | ✅ Etiquetas por empresa (nome e cor), aplicadas em leads, com filtro na lista e exibição no funil. Isoladas por RLS, com teste automatizado. |
| Marca da empresa | ✅ Logo (PNG/JPG/WEBP até 1 MB, SVG recusado por segurança) e cor principal aplicados no painel e no login. |
| Código de pareamento (Evolution) | ✅ Conexão do WhatsApp por código de 8 caracteres digitado no celular, além do QR Code. |
| Login com Google e Facebook para contas de anúncio | ✅ OAuth com o app da plataforma (configurado uma vez), escolha das contas após o login, reconexão, aviso de expiração do token da Meta (~60 dias) e `appsecret_proof`. Versões das APIs atualizadas (Google Ads v26, Meta v27.0). ⏳ Aprovações: Basic Access do developer token, verificação do app Google e App Review da Meta (`ads_read`). |
| Domínio próprio (opcional) | ✅ Cadastro pela empresa, prova de propriedade por registro TXT, verificação automática de DNS e de roteamento HTTPS, login restrito aos usuários da empresa naquele domínio e origem liberada para o tempo real. ⏳ A ativação no Coolify é manual (colar a lista em *Domains* e fazer redeploy). Automatizar pela API do Coolify exige redeploy da stack a cada domínio novo. |

## 5. Pendências que dependem de terceiros ou de decisão

1. **Meta:** Business Verification, App Review (`whatsapp_business_messaging`, `whatsapp_business_management`, `ads_read`) e Embedded Signup. *Começar já: leva semanas.*
2. **Google Ads:** developer token com Basic Access, OAuth consent verificado e conta MCC.
3. **Decisão sobre o QR Code (C2):** em quais planos oferecer e com qual termo de responsabilidade para o cliente.
4. **Jurídico/LGPD:** DPA com os clientes, prazos de retenção e texto de consentimento do tracker.
5. **Serviço headless** para a verificação 5 (Playwright em container separado).
6. ~~SMTP~~ ✅ implementado (configurar as variáveis `SMTP_*`).
7. **Testes de carga** (Fase 7) para dimensionar a VPS antes da operação comercial.
8. **Homologação** em servidor separado ou com limites de recursos.

## 6. Matriz dos critérios de aceitação (seção 14)

| # | Critério | Situação |
|---|---|---|
| 1 | Admin cadastra empresas | ✅ `/empresas` + `POST /tenants` (Super Admin com MFA) |
| 2 | Múltiplos sites por empresa | ✅ limitado pelo plano |
| 3 | Tracker independente por site | ✅ chave por site, rotacionável |
| 4 | Tracker identifica parâmetros de campanha | ✅ UTMs, gclid/gbraid/wbraid/fbclid/msclkid/ttclid, `_fbp`/`_fbc`/`_ga` |
| 5 | Registra cliques no WhatsApp | ✅ com código de jornada |
| 6 | Recebe mensagens reais | ✅ Cloud API + Evolution (validar com números reais na homologação) |
| 7 | Associa mensagens a contatos e leads | ✅ |
| 8 | Atendentes simultâneos | ✅ atribuição atômica + tempo real |
| 9 | Conversas isoladas por empresa e número | ✅ RLS + conversa ativa única por número e contato |
| 10 | CRM acompanha o funil | ✅ |
| 11 | Identifica eventos duplicados | ✅ `event_id` + painel de qualidade |
| 12 | Google Ads recebe conversões | ⚠️ implementado; depende do developer token aprovado |
| 13 | Meta recebe eventos | ⚠️ implementado; depende do app aprovado |
| 14 | Dashboard por campanha | ✅ (casamento UTM ↔ campanha por nome ou ID; usar `utm_campaign={campaignid}` melhora a precisão) |
| 15 | Módulo de tags identifica falhas | ✅ verificações 1–4; verificação 5 pendente (A14) |
| 16 | Operações críticas registradas | ✅ auditoria append-only |
| 17 | Dados isolados | ✅ RLS + teste automatizado no CI |
| 18 | Recupera dados após falhas | ⚠️ backup + reprocessamento do `webhook_inbox`; falta a rotina de teste de restauração |

## 7. Recomendações de operação

- **Nunca** use o número principal da empresa em teste via QR Code. Aqueça números novos antes de usar.
- Use `utm_campaign={campaignid}` (Google) e `utm_campaign={{campaign.id}}` (Meta) nos anúncios para casar o investimento com os leads sem depender do nome.
- Faça backup da `ENCRYPTION_KEY` e da `SERVICE_PASSWORD_64_BACKUP` num cofre de senhas fora do servidor: sem elas, credenciais e backups ficam irrecuperáveis.
- Fixe a tag da imagem da Evolution (`EVOLUTION_IMAGE`) depois do primeiro deploy estável.
