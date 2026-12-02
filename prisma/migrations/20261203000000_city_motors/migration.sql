-- CreateTable
CREATE TABLE "CityMotorsData" (
    "key" VARCHAR(100) NOT NULL,
    "value" BYTEA NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CityMotorsData_pkey" PRIMARY KEY ("key")
);
