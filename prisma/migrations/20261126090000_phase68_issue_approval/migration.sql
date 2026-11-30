-- Permintaan persetujuan di dalam laporan masalah (mis. perubahan grade):
-- pelapor meminta persetujuan ke atasan / pihak terkait; penyetuju menjawab
-- Setuju / Tidak (dengan alasan). penyetujuIds = semua penyetuju (untuk cakupan data).
ALTER TABLE "ProspectIssue" ADD COLUMN IF NOT EXISTS "persetujuan" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "ProspectIssue" ADD COLUMN IF NOT EXISTS "penyetujuIds" JSONB NOT NULL DEFAULT '[]';
