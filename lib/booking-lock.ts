import { Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import { timeToMinutes } from "@/lib/slots";

/**
 * Transaction options for MySQL booking/concurrency-critical paths.
 *
 * Isolation level MUST be ReadCommitted on MySQL 8.4:
 * MySQL's default REPEATABLE READ establishes its consistent-read snapshot at
 * the first plain SELECT in the transaction. If an overlap check ran under
 * REPEATABLE READ, it could read a stale snapshot and miss a booking committed
 * by a competing transaction while waiting for the row lock. READ COMMITTED
 * guarantees every query inside the transaction reads the latest committed
 * rows after acquiring `SELECT ... FOR UPDATE`.
 */
export const BOOKING_TX_OPTIONS = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
  maxWait: 5000,
  timeout: 15000,
} as const;

export type BookingTx = Prisma.TransactionClient;

/**
 * Detect MySQL deadlock (error 1213 / ER_LOCK_DEADLOCK) or Prisma P2034
 * ("Transaction failed due to a write conflict or a deadlock").
 */
export function isMySqlDeadlockError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (err.code === "P2034") return true;
  if (err.meta && String(err.meta.code) === "1213") return true;
  if (typeof err.message === "string") {
    return (
      err.message.includes("Deadlock found") ||
      err.message.includes("ER_LOCK_DEADLOCK") ||
      err.message.includes("1213")
    );
  }
  return false;
}

/**
 * Acquire MySQL row-level `FOR UPDATE` locks on the given Employee rows in
 * sorted-id order to prevent deadlocks on multi-service / multi-specialist
 * transactions. Must be called as the very first statement in the transaction.
 */
export async function lockEmployeesForUpdate(
  tx: BookingTx,
  employeeIds: string[]
): Promise<void> {
  const sortedIds = Array.from(new Set(employeeIds.filter(Boolean))).sort();
  for (const employeeId of sortedIds) {
    await tx.$queryRaw`SELECT id FROM \`Employee\` WHERE id = ${employeeId} FOR UPDATE`;
  }
}

/**
 * Execute a booking-critical transaction with `READ COMMITTED` isolation,
 * deterministic sorted `Employee` `FOR UPDATE` row locking as the first
 * statement, and automatic retry on MySQL deadlock (1213 / P2034).
 */
export async function withEmployeeBookingTransaction<T>(
  employeeIds: string[],
  fn: (tx: BookingTx) => Promise<T>,
  maxRetries = 2
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await db.$transaction(async (tx) => {
        await lockEmployeesForUpdate(tx, employeeIds);
        return fn(tx);
      }, BOOKING_TX_OPTIONS);
    } catch (error) {
      if (attempt < maxRetries && isMySqlDeadlockError(error)) {
        attempt++;
        continue;
      }
      throw error;
    }
  }
}

/**
 * Check whether an employee already has an active ("confirmed" or "pending")
 * booking on `bookingDate` whose [slotStart, slotEnd) interval overlaps the
 * requested [slotStart, slotEnd) interval.
 */
export async function hasOverlappingBooking(
  tx: BookingTx,
  employeeId: string,
  bookingDate: Date,
  slotStart: string,
  slotEnd: string
): Promise<boolean> {
  const dayStart = new Date(bookingDate);
  dayStart.setUTCHours(0, 0, 0, 0);
  const dayEnd = new Date(bookingDate);
  dayEnd.setUTCHours(23, 59, 59, 999);

  const existingBookings = await tx.booking.findMany({
    where: {
      employeeId,
      date: { gte: dayStart, lte: dayEnd },
      status: { in: ["confirmed", "pending"] },
      slotStart: { not: null },
      slotEnd: { not: null },
    },
    select: {
      slotStart: true,
      slotEnd: true,
    },
  });

  const reqStart = timeToMinutes(slotStart);
  const reqEnd = timeToMinutes(slotEnd);

  return existingBookings.some(
    (b) =>
      b.slotStart !== null &&
      b.slotEnd !== null &&
      reqStart < timeToMinutes(b.slotEnd) &&
      timeToMinutes(b.slotStart) < reqEnd
  );
}
