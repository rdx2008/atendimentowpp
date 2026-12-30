// Teste de ponta a ponta da API pelo proxy do painel (executado dentro do container `web`).
// Cobre: empresa + proprietário, etiquetas de lead, marca e domínio próprio.
// Uso: node - < api-smoke.cjs   (variáveis ADMIN_EMAIL e ADMIN_PASSWORD)
const BASE = 'http://127.0.0.1:3000/api/v1';

async function call(method, path, { token, body, expect = [200, 201], headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!expect.includes(res.status)) throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 400)}`);
  return data;
}

function assert(cond, msg) {
  if (!cond) throw new Error(`Falhou: ${msg}`);
  console.log(`ok - ${msg}`);
}

(async () => {
  const admin = await call('POST', '/auth/login', { body: { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD } });
  const ownerEmail = `dono-${Date.now()}@example.com`;
  const ownerPassword = 'SenhaForte123456';
  const tenant = await call('POST', '/tenants', {
    token: admin.accessToken,
    body: { name: 'Empresa Smoke', owner: { name: 'Dono Smoke', email: ownerEmail, password: ownerPassword } },
  });
  assert(tenant && tenant.id, 'Super Admin cria empresa com proprietário');

  const owner = await call('POST', '/auth/login', { body: { email: ownerEmail, password: ownerPassword } });
  const t = owner.accessToken;
  const me = await call('GET', '/auth/me', { token: t });
  assert(me.activeTenant && me.activeTenant.id === tenant.id && me.domainTenant === null, 'proprietário entra na própria empresa');

  // ---------------- etiquetas
  const vip = await call('POST', '/lead-tags', { token: t, body: { name: 'VIP', color: '#7C3AED' } });
  assert(vip.color === '#7c3aed' && vip.leadCount === 0, 'cria etiqueta (cor normalizada)');
  await call('POST', '/lead-tags', { token: t, body: { name: 'vip', color: '#000000' }, expect: [409] });
  assert(true, 'recusa etiqueta com nome repetido');
  const retorno = await call('POST', '/lead-tags', { token: t, body: { name: 'Retornar amanhã', color: '#d97706' } });

  const lead = await call('POST', '/leads', { token: t, body: { contact: { name: 'Cliente Smoke', phone: '11987654321' } } });
  const tags = await call('PUT', `/leads/${lead.id}/tags`, { token: t, body: { tagIds: [vip.id, retorno.id, vip.id] } });
  assert(Array.isArray(tags) && tags.length === 2 && tags[0].name === 'Retornar amanhã', 'aplica etiquetas ao lead (sem repetir, em ordem)');

  const filtered = await call('GET', `/leads?tagId=${vip.id}`, { token: t });
  assert(filtered.total === 1 && filtered.items[0].tags.length === 2, 'filtra a lista de leads por etiqueta');
  const detail = await call('GET', `/leads/${lead.id}`, { token: t });
  assert(detail.tags.map((x) => x.name).includes('VIP'), 'detalhe do lead traz as etiquetas');

  await call('PUT', `/leads/${lead.id}/tags`, { token: t, body: { tagIds: ['00000000-0000-4000-8000-000000000000'] }, expect: [400] });
  assert(true, 'recusa etiqueta inexistente');

  await call('DELETE', `/lead-tags/${vip.id}`, { token: t });
  const after = await call('GET', `/leads/${lead.id}`, { token: t });
  assert(after.tags.length === 1, 'excluir etiqueta remove dos leads');

  // ---------------- marca
  const pub = await call('GET', '/branding');
  assert(pub.tenantId === null, 'domínio principal usa a marca da plataforma');
  const branding = await call('PATCH', '/tenant/branding', { token: t, body: { primaryColor: '#0EA5E9' } });
  assert(branding.primaryColor === '#0ea5e9', 'define a cor da marca');
  await call('PATCH', '/tenant/branding', { token: t, body: { primaryColor: 'azul' }, expect: [400] });
  assert(true, 'recusa cor inválida');

  // ---------------- domínio próprio
  const dom = await call('PUT', '/tenant/domain', { token: t, body: { domain: 'https://Painel.Dominio-Inexistente-Smoke.com.br/' } });
  assert(dom.domain === 'painel.dominio-inexistente-smoke.com.br' && dom.status === 'PENDING_DNS', 'cadastra domínio próprio e fica aguardando DNS');
  assert(typeof dom.dns.cnameTarget === 'string' && dom.dns.cnameTarget.length > 0, 'informa o destino do CNAME');
  assert(dom.txt && dom.txt.name === '_leadplatform.painel.dominio-inexistente-smoke.com.br' && dom.txt.value.startsWith('lead-platform-verify='), 'pede registro TXT de propriedade');
  const list = await call('GET', '/custom-domains', { token: admin.accessToken });
  assert(list.items.some((i) => i.customDomain === 'painel.dominio-inexistente-smoke.com.br'), 'Super Admin vê o domínio cadastrado');
  assert(!list.coolifyDomains.includes('dominio-inexistente-smoke'), 'domínio sem propriedade comprovada fica fora da lista do Coolify');
  await call('DELETE', '/tenant/domain', { token: t });
  assert(true, 'remove o domínio próprio');

  // ---------------- rastreamento (passa pela fila e pelo worker)
  const site = await call('POST', '/websites', { token: t, body: { name: 'Site Smoke', domain: 'site-smoke.example.com' } });
  const eventId = `evt-smoke-${Date.now()}`;
  const accepted = await call('POST', '/tracking/events', {
    headers: { origin: 'https://site-smoke.example.com' },
    expect: [202],
    body: {
      siteKey: site.siteKey,
      events: [{ eventId, eventName: 'page_view', ts: Date.now(), visitorId: 'visitor-smoke-1', sessionId: 'session-smoke-1', url: 'https://site-smoke.example.com/?utm_source=google', consent: 'granted' }],
    },
  });
  assert(accepted.accepted === 1, 'tracker aceita o evento (fila)');
  let stored = null;
  for (let i = 0; i < 30 && !stored; i++) {
    const ev = await call('GET', `/events?websiteId=${site.id}`, { token: t });
    stored = ev.items.find((e) => e.eventId === eventId && e.processingStatus !== 'PENDING') || null;
    if (!stored) await new Promise((r) => setTimeout(r, 1000));
  }
  assert(stored && stored.processingStatus === 'PROCESSED', `worker processa o evento de rastreamento (${stored ? stored.processingStatus : 'não gravado'})`);

  // ---------------- login com Google/Facebook (sem apps configurados no teste)
  const prov = await call('GET', '/ad-oauth/providers', { token: t });
  assert(prov.google.enabled === false && prov.google.missing.includes('GOOGLE_ADS_DEVELOPER_TOKEN'), 'informa o que falta para o login com Google');
  assert(prov.meta.redirectUri.endsWith('/api/v1/ad-oauth/meta/callback'), 'informa a URL de retorno da Meta');
  await call('POST', '/ad-oauth/google/start', { token: t, expect: [400] });
  assert(true, 'recusa iniciar login sem app configurado');
  const cb = await fetch(`${BASE}/ad-oauth/google/callback?state=${'x'.repeat(40)}&code=abc`, { redirect: 'manual' });
  const loc = cb.headers.get('location') || '';
  assert(cb.status === 302 && loc.includes('oauth_error=expired'), 'retorno com state inválido volta ao painel com erro');
  const go = await fetch(`${BASE}/ad-oauth/meta/go?ticket=${'z'.repeat(40)}`, { redirect: 'manual' });
  assert(go.status === 302 && (go.headers.get('location') || '').includes('oauth_error=expired'), 'link de início inválido/expirado volta com erro');
  await call('GET', `/ad-oauth/pending/${'y'.repeat(40)}`, { token: t, expect: [404] });
  assert(true, 'conexão pendente inexistente responde 404');

  console.log('API: todos os testes passaram.');
})().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
