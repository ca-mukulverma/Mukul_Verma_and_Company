-- GSTR-9: quarters of the year filed quarterly (QRMP), set by hand for a
-- party that was a quarterly filer that year and is monthly now. NULL: the
-- frequency is decided from the returns, as before.

-- AlterTable
ALTER TABLE "Gstr9Job" ADD COLUMN "filingQuarters" JSONB;
