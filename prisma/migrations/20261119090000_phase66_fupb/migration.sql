-- FUP B: usulan pembelian ke Purchasing / IPC (phase 66)
CREATE TABLE "Fupb" (
    "id" TEXT NOT NULL,
    "noFupb" TEXT NOT NULL,
    "tglFupb" TEXT NOT NULL,
    "cabang" TEXT NOT NULL,
    "reg" INTEGER,
    "pengaju" TEXT NOT NULL,
    "customer" TEXT,
    "kontrakId" TEXT,
    "kontrakNomor" TEXT,
    "items" JSONB NOT NULL DEFAULT '[]',
    "totalBerat" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "totalHarga" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "estimasi" TEXT,
    "catatan" TEXT,
    "status" TEXT NOT NULL DEFAULT 'diajukan',
    "purchNote" TEXT,
    "history" JSONB NOT NULL DEFAULT '[]',
    "createdById" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Fupb_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Fupb_noFupb_key" ON "Fupb"("noFupb");
CREATE INDEX "Fupb_cabang_idx" ON "Fupb"("cabang");
CREATE INDEX "Fupb_status_idx" ON "Fupb"("status");
CREATE INDEX "Fupb_createdAt_idx" ON "Fupb"("createdAt");
ALTER TYPE "ActivityEntity" ADD VALUE IF NOT EXISTS 'fupb';
