/** One-off: verify PasswordResetToken / EmailVerificationToken DB shape after Phase 2.1 migration. */
import { PrismaClient } from "@prisma/client";

const dbUrl = (process.env.DATABASE_URL || "").trim();
if (dbUrl.includes("neon.tech") || dbUrl.toLowerCase().startsWith("postgres")) {
  throw new Error(
    "FATAL SAFETY VIOLATION: Refusing to run scripts/verify-token-tables.ts against neon.tech or postgres. Set DATABASE_URL to local MySQL."
  );
}

const db = new PrismaClient();
(async () => {
  const cols: Array<{ column_name?: string; COLUMN_NAME?: string }> =
    await db.$queryRawUnsafe(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = 'PasswordResetToken'"
    );
  const tbl: Array<{ table_name?: string; TABLE_NAME?: string }> =
    await db.$queryRawUnsafe(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'EmailVerificationToken'"
    );
  const colNames = cols
    .map((c) => c.column_name ?? c.COLUMN_NAME ?? "")
    .filter(Boolean)
    .sort();
  console.log("PasswordResetToken cols:", colNames.join(", "));
  console.log("EmailVerificationToken exists:", tbl.length === 1);
  await db.$disconnect();
})();
