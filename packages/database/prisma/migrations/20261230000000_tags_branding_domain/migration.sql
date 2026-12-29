-- CreateEnum
CREATE TYPE "CustomDomainStatus" AS ENUM ('PENDING_DNS', 'PENDING_ACTIVATION', 'ACTIVE', 'ERROR');

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "brand_primary_color" TEXT,
ADD COLUMN     "custom_domain" TEXT,
ADD COLUMN     "custom_domain_activated_at" TIMESTAMP(3),
ADD COLUMN     "custom_domain_checked_at" TIMESTAMP(3),
ADD COLUMN     "custom_domain_message" TEXT,
ADD COLUMN     "custom_domain_status" "CustomDomainStatus",
ADD COLUMN     "custom_domain_token" TEXT,
ADD COLUMN     "logo_key" TEXT;

-- CreateTable
CREATE TABLE "lead_tags" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lead_tags_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "lead_tag_assignments" (
    "tenant_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "tag_id" UUID NOT NULL,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_tag_assignments_pkey" PRIMARY KEY ("tenant_id","lead_id","tag_id")
);

-- CreateIndex
CREATE INDEX "lead_tags_tenant_id_idx" ON "lead_tags"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "lead_tags_tenant_id_id_key" ON "lead_tags"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "lead_tag_assignments_tenant_id_tag_id_idx" ON "lead_tag_assignments"("tenant_id", "tag_id");

-- CreateIndex
CREATE UNIQUE INDEX "tenants_custom_domain_key" ON "tenants"("custom_domain");

-- AddForeignKey
ALTER TABLE "lead_tag_assignments" ADD CONSTRAINT "lead_tag_assignments_tenant_id_lead_id_fkey" FOREIGN KEY ("tenant_id", "lead_id") REFERENCES "leads"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_tag_assignments" ADD CONSTRAINT "lead_tag_assignments_tenant_id_tag_id_fkey" FOREIGN KEY ("tenant_id", "tag_id") REFERENCES "lead_tags"("tenant_id", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Nome de etiqueta único por empresa, sem diferenciar maiúsculas.
CREATE UNIQUE INDEX "lead_tags_tenant_name_ci" ON "lead_tags" ("tenant_id", lower("name"));

ALTER TABLE "lead_tags" ADD CONSTRAINT "lead_tags_color_hex" CHECK ("color" ~ '^#[0-9a-fA-F]{6}$');
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_brand_color_hex" CHECK ("brand_primary_color" IS NULL OR "brand_primary_color" ~ '^#[0-9a-fA-F]{6}$');
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_custom_domain_lower" CHECK ("custom_domain" IS NULL OR "custom_domain" = lower("custom_domain"));

-- RLS e FK para tenants nas novas tabelas (o setup-roles também reaplica a cada deploy).
SELECT app_apply_tenant_rls();
