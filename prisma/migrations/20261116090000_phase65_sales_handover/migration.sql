-- Serah terima Sales (phase 65)
CREATE TABLE "SalesHandover" (
    "id" TEXT NOT NULL,
    "fromUserId" TEXT NOT NULL,
    "fromSe" TEXT NOT NULL,
    "fromName" TEXT NOT NULL,
    "cabang" TEXT,
    "reg" INTEGER,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "effectiveDate" TEXT NOT NULL,
    "accountAction" TEXT NOT NULL DEFAULT 'tetap',
    "targetMode" TEXT NOT NULL DEFAULT 'tetap',
    "recipients" JSONB NOT NULL DEFAULT '[]',
    "moves" JSONB NOT NULL DEFAULT '{}',
    "byId" TEXT NOT NULL,
    "byName" TEXT NOT NULL,
    "byRole" TEXT NOT NULL,
    "undoneAt" TIMESTAMP(3),
    "undoneBy" TEXT,
    "undoNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "SalesHandover_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SalesHandover_fromUserId_idx" ON "SalesHandover"("fromUserId");
CREATE INDEX "SalesHandover_cabang_idx" ON "SalesHandover"("cabang");
CREATE INDEX "SalesHandover_createdAt_idx" ON "SalesHandover"("createdAt");
