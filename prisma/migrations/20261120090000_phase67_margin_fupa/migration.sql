-- Persetujuan diskon juga untuk FUP A (harga PO dibanding harga jual Purchasing / saran stok).
ALTER TABLE "MarginApproval" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'penawaran';
ALTER TABLE "MarginApproval" ADD COLUMN IF NOT EXISTS "fupaId" TEXT;
CREATE INDEX IF NOT EXISTS "MarginApproval_fupaId_idx" ON "MarginApproval"("fupaId");
