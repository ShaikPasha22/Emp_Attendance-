-- AlterTable
ALTER TABLE "User" ADD COLUMN     "hrPartnerId" TEXT;

-- CreateIndex
CREATE INDEX "User_hrPartnerId_idx" ON "User"("hrPartnerId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_hrPartnerId_fkey" FOREIGN KEY ("hrPartnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
