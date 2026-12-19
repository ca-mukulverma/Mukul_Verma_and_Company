-- A return filed by the client (or someone else), not by the firm
-- (docs/COMPLIANCE.md "Not filed by us"): the period is closed without a
-- bill, with the staff's remark; its files and figures are still kept.

-- AlterTable
ALTER TABLE "ComplianceItem" ADD COLUMN "notByUs" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "notByUsNote" VARCHAR(500);
