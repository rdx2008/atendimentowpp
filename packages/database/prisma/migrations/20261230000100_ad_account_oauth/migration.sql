-- CreateEnum
CREATE TYPE "AdAuthMethod" AS ENUM ('OAUTH', 'MANUAL');

-- AlterTable
ALTER TABLE "ad_accounts" ADD COLUMN     "auth_method" "AdAuthMethod" NOT NULL DEFAULT 'MANUAL',
ADD COLUMN     "connected_at" TIMESTAMP(3),
ADD COLUMN     "connected_by" UUID,
ADD COLUMN     "connected_identity" TEXT,
ADD COLUMN     "credentials_expire_at" TIMESTAMP(3);

