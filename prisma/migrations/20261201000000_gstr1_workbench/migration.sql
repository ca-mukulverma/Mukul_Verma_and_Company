-- CreateTable
CREATE TABLE "Gstr1Workbench" (
    "id" CHAR(36) NOT NULL,
    "itemId" CHAR(36) NOT NULL,
    "version" VARCHAR(20) NOT NULL,
    "state" JSONB,
    "savedAt" TIMESTAMP(3),
    "savedById" CHAR(36),
    "workingAt" TIMESTAMP(3),
    "workingBytes" INTEGER,
    "summary" JSONB,
    "lockedById" CHAR(36),
    "lockedAt" TIMESTAMP(3),
    "lockToken" VARCHAR(40),
    "rawPurgedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Gstr1Workbench_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Gstr1WorkbenchFile" (
    "id" CHAR(36) NOT NULL,
    "workbenchId" CHAR(36) NOT NULL,
    "slot" VARCHAR(10) NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "size" INTEGER NOT NULL,
    "storageKey" VARCHAR(200) NOT NULL,
    "uploaded" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Gstr1WorkbenchFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Gstr1Workbench_itemId_key" ON "Gstr1Workbench"("itemId");

-- CreateIndex
CREATE INDEX "Gstr1Workbench_rawPurgedAt_idx" ON "Gstr1Workbench"("rawPurgedAt");

-- CreateIndex
CREATE INDEX "Gstr1WorkbenchFile_workbenchId_idx" ON "Gstr1WorkbenchFile"("workbenchId");

-- AddForeignKey
ALTER TABLE "Gstr1Workbench" ADD CONSTRAINT "Gstr1Workbench_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ComplianceItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr1Workbench" ADD CONSTRAINT "Gstr1Workbench_savedById_fkey" FOREIGN KEY ("savedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr1Workbench" ADD CONSTRAINT "Gstr1Workbench_lockedById_fkey" FOREIGN KEY ("lockedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Gstr1WorkbenchFile" ADD CONSTRAINT "Gstr1WorkbenchFile_workbenchId_fkey" FOREIGN KEY ("workbenchId") REFERENCES "Gstr1Workbench"("id") ON DELETE CASCADE ON UPDATE CASCADE;

