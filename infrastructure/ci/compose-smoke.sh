#!/usr/bin/env bash
# Sobe o docker-compose.yml de produção (o mesmo que o Coolify usa) e confere se a
# stack fica saudável: migrações + RLS + seed, API, worker, painel, Evolution e login.
# Em produção a Evolution é externa; aqui sobe uma descartável (infrastructure/ci/evolution.yml).
# Os valores SERVICE_* simulam o que o Coolify gera no primeiro deploy.
set -euo pipefail
STAGE=init
cd "$(dirname "$0")/../.."

rand() { head -c 64 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c "$1"; }
ADMIN_EMAIL=smoke@example.com
ADMIN_PASSWORD=$(rand 32)

cat > .env.smoke <<EOF
SERVICE_URL_WEB=http://localhost:3000
SERVICE_URL_API=http://localhost:3001
SERVICE_PASSWORD_POSTGRES=$(rand 32)
SERVICE_PASSWORD_APPDB=$(rand 32)
SERVICE_PASSWORD_SYSTEMDB=$(rand 32)
SERVICE_PASSWORD_REDIS=$(rand 32)
SERVICE_PASSWORD_64_JWT=$(rand 64)
SERVICE_PASSWORD_64_ENCRYPTION=$(rand 64)
SERVICE_PASSWORD_64_BACKUP=$(rand 64)
SERVICE_PASSWORD_METAVERIFY=$(rand 32)
SERVICE_USER_MINIO=$(rand 16)
SERVICE_PASSWORD_MINIO=$(rand 32)
SERVICE_PASSWORD_SUPERADMIN=$ADMIN_PASSWORD
SUPERADMIN_EMAIL=$ADMIN_EMAIL
# Sem MFA só no teste: o Super Admin precisa criar a empresa pela API.
REQUIRE_ADMIN_MFA=false
EVOLUTION_API_URL=http://evolution:8080
EVOLUTION_API_KEY=$(rand 64)
EVOLUTION_WEBHOOK_BASE_URL=http://api:3001
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_FROM=Lead Platform <no-reply@example.com>
EOF

# exclude_from_hc é uma chave do Coolify; o docker compose puro não a aceita.
grep -v 'exclude_from_hc' docker-compose.yml > docker-compose.smoke.yml
DC=(docker compose -p smoke --env-file .env.smoke -f docker-compose.smoke.yml -f infrastructure/ci/evolution.yml -f infrastructure/ci/mailpit.yml)

cleanup() {
  status=$?
  # Copia o log da etapa antes que a saída da limpeza (logs dos serviços) seja anexada a ele.
  cp /tmp/smoke-stage.log /tmp/smoke-fail.log 2>/dev/null || true
  if [ $status -ne 0 ]; then
    echo "::group::Logs dos serviços"
    "${DC[@]}" ps -a || true
    "${DC[@]}" logs --no-color --tail=150 || true
    echo "::endgroup::"
    # Também como anotações do GitHub (visíveis no resumo da execução).
    annotate() { local t=$1 m; m=$(cat); m=${m//'%'/'%25'}; m=${m//$'\r'/'%0D'}; m=${m//$'\n'/'%0A'}; echo "::error title=$t::$m"; }
    tail -c 6000 /tmp/smoke-fail.log 2>/dev/null | annotate "falha na etapa $STAGE" || true
    "${DC[@]}" ps -a --format '{{.Service}} {{.Status}}' 2>&1 | annotate "estado dos serviços" || true
    for s in $("${DC[@]}" config --services); do
      st=$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$("${DC[@]}" ps -aq "$s")" 2>/dev/null || echo "sem container")
      case "$st" in "running 0 healthy"|"running 0 "|"exited 0 ") continue ;; esac
      "${DC[@]}" logs --no-color --tail=40 "$s" 2>&1 | tail -c 6000 | annotate "$s ($st)" || true
    done
  fi
  "${DC[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  rm -f .env.smoke docker-compose.smoke.yml
  exit $status
}
trap cleanup EXIT

STAGE=config; "${DC[@]}" config --quiet
STAGE=build; BUILDKIT_PROGRESS=plain "${DC[@]}" build 2>&1 | tee /tmp/smoke-stage.log
STAGE=up; "${DC[@]}" up -d 2>&1 | tee /tmp/smoke-stage.log
STAGE=checks
# Daqui em diante, toda a saída também vai para o log anexado às anotações em caso de falha.
exec > >(tee /tmp/smoke-stage.log) 2>&1

health() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$("${DC[@]}" ps -aq "$1")" 2>/dev/null || echo missing; }

echo "Aguardando a stack ficar saudável..."
for i in $(seq 1 90); do
  migrate_state=$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$("${DC[@]}" ps -aq migrate)" 2>/dev/null || echo "missing 0")
  if [[ "$migrate_state" == exited* && "$migrate_state" != "exited 0" ]]; then
    echo "migrate falhou: $migrate_state"; exit 1
  fi
  api=$(health api); worker=$(health worker); web=$(health web)
  echo "[$i] migrate=$migrate_state api=$api worker=$worker web=$web"
  if [ "$api" = healthy ] && [ "$worker" = healthy ] && [ "$web" = healthy ]; then break; fi
  if [ "$i" = 90 ]; then echo "Tempo esgotado"; exit 1; fi
  sleep 5
done

node_in() { "${DC[@]}" exec -T "$1" node -e "$2"; }

echo "Health da API:"
node_in web "fetch('http://api:3001/api/v1/health').then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)})"

echo "Login do Super Admin pelo proxy do painel:"
node_in web "fetch('http://127.0.0.1:3000/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({email:'$ADMIN_EMAIL',password:'$ADMIN_PASSWORD'})}).then(async r=>{const t=await r.text();console.log(r.status,t.replace(/\"accessToken\":\"[^\"]+\"/,'\"accessToken\":\"***\"'));process.exit(r.ok&&t.includes('accessToken')?0:1)})"

echo "Tracker publicado:"
node_in web "fetch('http://api:3001/tracker.min.js').then(r=>{console.log(r.status,r.headers.get('content-type'));process.exit(r.ok?0:1)})"

echo "Evolution API respondendo na rede interna:"
for i in $(seq 1 30); do
  if node_in web "fetch('http://evolution:8080/').then(r=>{console.log(r.status);process.exit(r.status<500?0:1)}).catch(()=>process.exit(1))"; then break; fi
  if [ "$i" = 30 ]; then echo "Evolution não respondeu"; exit 1; fi
  sleep 5
done

echo "API autenticando na Evolution com EVOLUTION_API_URL/EVOLUTION_API_KEY:"
node_in api "fetch(process.env.EVOLUTION_API_URL+'/instance/fetchInstances',{headers:{apikey:process.env.EVOLUTION_API_KEY}}).then(async r=>{console.log(r.status,(await r.text()).slice(0,200));process.exit(r.ok?0:1)})"

echo "Fluxos da API (empresa, etiquetas, marca e domínio próprio):"
"${DC[@]}" exec -T -e ADMIN_EMAIL="$ADMIN_EMAIL" -e ADMIN_PASSWORD="$ADMIN_PASSWORD" web node - < infrastructure/ci/api-smoke.cjs

echo "Stack saudável."
