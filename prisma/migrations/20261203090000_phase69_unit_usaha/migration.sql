-- Unit usaha: Tira Steel (TS), Tira Andalan Steel (TAS), Alpha Austenite (AA).
-- Semua data lama otomatis TS. Akun pimpinan / purchasing memakai unitUsaha
-- (kosong = VP Steel / GM TS / Purchasing TS) — lihat src/lib/units.ts.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT;
ALTER TABLE "Prospect" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';
ALTER TABLE "Rfq" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';
ALTER TABLE "Fupa" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';
ALTER TABLE "MarginApproval" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';
ALTER TABLE "BudgetTarget" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';
ALTER TABLE "SeTarget" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';
ALTER TABLE "AnnualTarget" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';
ALTER TABLE "Vendor" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';
ALTER TABLE "StockItem" ADD COLUMN IF NOT EXISTS "unitUsaha" TEXT NOT NULL DEFAULT 'TS';

-- Target kini unik per unit.
DROP INDEX IF EXISTS "BudgetTarget_cabang_periode_key";
CREATE UNIQUE INDEX IF NOT EXISTS "BudgetTarget_cabang_periode_unitUsaha_key" ON "BudgetTarget"("cabang", "periode", "unitUsaha");
DROP INDEX IF EXISTS "SeTarget_se_periode_key";
CREATE UNIQUE INDEX IF NOT EXISTS "SeTarget_se_periode_unitUsaha_key" ON "SeTarget"("se", "periode", "unitUsaha");
DROP INDEX IF EXISTS "AnnualTarget_cabang_year_key";
CREATE UNIQUE INDEX IF NOT EXISTS "AnnualTarget_cabang_year_unitUsaha_key" ON "AnnualTarget"("cabang", "year", "unitUsaha");

-- PIC Line 05 kini bernama Estimator (role tetap purchasing05).
-- Aturan persetujuan harga berbasis margin: opsRules diisi default di kode
-- (marginSe 30, marginBm 25, marginGm 15, stockMarginPct 35) bila belum ada.
