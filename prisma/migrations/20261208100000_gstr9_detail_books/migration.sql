-- GSTR-9: the returns read invoice by invoice (rate-wise, HSN, next and
-- previous year's items) and the books pulled from Tally. New columns only.

-- AlterTable
ALTER TABLE "Gstr9Job" ADD COLUMN "detail" JSONB,
ADD COLUMN "detailAt" TIMESTAMP(3),
ADD COLUMN "books" JSONB;
