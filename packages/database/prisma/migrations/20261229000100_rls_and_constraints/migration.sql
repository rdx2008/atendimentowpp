-- ============================================================================
-- Row Level Security, chaves estrangeiras para tenants e restrições de negócio
-- que o Prisma não expressa (índices parciais e CHECKs).
-- ============================================================================

-- Função idempotente: aplica RLS + FK de tenant em toda tabela com tenant_id.
-- Também é chamada pelo script setup-roles a cada deploy, cobrindo tabelas novas.
CREATE OR REPLACE FUNCTION app_apply_tenant_rls() RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT c.table_name
    FROM information_schema.columns c
    JOIN information_schema.tables tb
      ON tb.table_name = c.table_name AND tb.table_schema = c.table_schema
    WHERE c.table_schema = 'public'
      AND c.column_name = 'tenant_id'
      AND tb.table_type = 'BASE TABLE'
      AND c.table_name NOT IN ('webhook_inbox', 'refresh_tokens')
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t.table_name);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t.table_name);
    EXECUTE format(
      $p$CREATE POLICY tenant_isolation ON %I
           USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
           WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)$p$,
      t.table_name
    );

    IF t.table_name NOT IN ('tenant_users', 'audit_logs')
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = t.table_name || '_tenant_fk') THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE RESTRICT',
        t.table_name, t.table_name || '_tenant_fk'
      );
    END IF;
  END LOOP;
END;
$$;

SELECT app_apply_tenant_rls();

-- Um único lead aberto por contato (evita duplicidade em webhooks concorrentes).
CREATE UNIQUE INDEX IF NOT EXISTS leads_one_open_per_contact
  ON leads (tenant_id, contact_id)
  WHERE status NOT IN ('WON', 'LOST') AND deleted_at IS NULL;

-- Uma única conversa ativa por número WhatsApp + contato.
CREATE UNIQUE INDEX IF NOT EXISTS conversations_one_active
  ON conversations (tenant_id, whatsapp_account_id, contact_id)
  WHERE status <> 'CLOSED';

-- Valores financeiros não negativos.
ALTER TABLE leads ADD CONSTRAINT leads_values_non_negative
  CHECK ((estimated_value IS NULL OR estimated_value >= 0) AND (sale_value IS NULL OR sale_value >= 0));
ALTER TABLE quotes ADD CONSTRAINT quotes_amount_non_negative CHECK (amount >= 0);
ALTER TABLE conversion_events ADD CONSTRAINT conversion_value_non_negative
  CHECK (conversion_value IS NULL OR conversion_value >= 0);
ALTER TABLE campaign_metrics_daily ADD CONSTRAINT spend_non_negative CHECK (spend >= 0);

-- Códigos de jornada expirados são consultados por data.
CREATE INDEX IF NOT EXISTS journey_tokens_expires_idx ON journey_tokens (expires_at) WHERE matched_at IS NULL;
