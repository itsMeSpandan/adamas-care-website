/**
 * Test Environment Safety Guard
 *
 * Runs before any test files execute. Aborts the test run if DATABASE_URL
 * contains "neon.tech" or starts with "postgres" to prevent accidental writes
 * against Neon or any PostgreSQL database.
 */
import { vi } from "vitest";

const dbUrl = (process.env.DATABASE_URL || "").trim();

if (dbUrl.includes("neon.tech") || dbUrl.toLowerCase().startsWith("postgres")) {
  throw new Error(
    "\n====================================================================\n" +
      "FATAL SAFETY VIOLATION:\n" +
      "DATABASE_URL points to 'neon.tech' or 'postgres'.\n" +
      "Tests on docker-mysql must ONLY run against the local MySQL container.\n" +
      "Explicitly set:\n" +
      'DATABASE_URL="mysql://grace:grace@localhost:3306/grace"\n' +
      "====================================================================\n"
  );
}

// Polyfill next/cache for route handlers executed in node/vitest context
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));
