/**
 * EDGE-01 concurrent booking test (MySQL 8.4) — verifies row-level
 * `SELECT ... FOR UPDATE` under `READ COMMITTED` via `withEmployeeBookingTransaction`
 * and `hasOverlappingBooking` against the local MySQL container.
 *
 * Scenarios covered:
 * 1. N simultaneous bookings for the same specialist and slot -> exactly one succeeds.
 * 2. A normal booking and a waitlist claim racing for the same slot -> exactly one wins.
 * 3. Overlapping (non-identical) slots for the same specialist -> conflict.
 * 4. Two simultaneous bookings for different specialists -> both succeed (no over-locking).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { db } from "@/lib/db";
import {
  withEmployeeBookingTransaction,
  hasOverlappingBooking,
} from "@/lib/booking-lock";

const TEST_EMPLOYEE_A = "priya-sharma";
const TEST_EMPLOYEE_B = "kavya-iyer";
const TEST_EMAIL = "edge01@test.com";
const TEST_DATE_1 = new Date("2027-03-15T00:00:00.000Z");
const TEST_DATE_2 = new Date("2027-03-16T00:00:00.000Z");
const TEST_DATE_3 = new Date("2027-03-17T00:00:00.000Z");
const TEST_DATE_4 = new Date("2027-03-18T00:00:00.000Z");

let waitlistTestUserId: string;

async function tryBook(
  employeeId: string,
  date: Date,
  slotStart: string,
  slotEnd: string,
  label: string
): Promise<{ success: boolean; error?: string }> {
  try {
    await withEmployeeBookingTransaction([employeeId], async (tx) => {
      if (await hasOverlappingBooking(tx, employeeId, date, slotStart, slotEnd)) {
        throw new Error("CONFLICT");
      }

      await tx.booking.create({
        data: {
          employeeId,
          userId: null,
          date,
          timeSlot: slotStart,
          slotStart,
          slotEnd,
          name: `Edge-01 Test (${label})`,
          email: TEST_EMAIL,
          phone: "+91 00000 00000",
          status: "confirmed",
          price: 100,
        },
      });
    });

    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return { success: false, error: message };
  }
}

async function tryWaitlistClaim(
  waitlistId: string,
  employeeId: string,
  userId: string,
  date: Date,
  slotStart: string,
  slotEnd: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const outcome = await withEmployeeBookingTransaction([employeeId], async (tx) => {
      const freshEntry = await tx.waitlist.findUnique({ where: { id: waitlistId } });
      if (!freshEntry || freshEntry.status !== "notified") {
        throw new Error("NOT_NOTIFIED");
      }

      if (await hasOverlappingBooking(tx, employeeId, date, slotStart, slotEnd)) {
        await tx.waitlist.update({
          where: { id: waitlistId },
          data: { status: "expired" },
        });
        throw new Error("CONFLICT");
      }

      await tx.booking.create({
        data: {
          employeeId,
          userId,
          date,
          timeSlot: slotStart,
          slotStart,
          slotEnd,
          name: "Edge-01 Waitlist Claim",
          email: TEST_EMAIL,
          phone: "+91 00000 00000",
          status: "confirmed",
          price: 100,
        },
      });

      await tx.waitlist.update({
        where: { id: waitlistId },
        data: { status: "claimed" },
      });

      return "claimed";
    });

    return { success: outcome === "claimed" };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return { success: false, error: message };
  }
}

describe("EDGE-01: Concurrent booking race condition (real MySQL DB)", () => {
  beforeAll(async () => {
    await db.booking.deleteMany({ where: { email: TEST_EMAIL } });
    await db.user.deleteMany({ where: { email: "edge01-waitlist@test.com" } });

    const user = await db.user.create({
      data: {
        name: "Edge01 Waitlist User",
        email: "edge01-waitlist@test.com",
        password: "x",
        avatarUrl: "",
      },
    });
    waitlistTestUserId = user.id;
  });

  afterAll(async () => {
    await db.waitlist.deleteMany({ where: { userId: waitlistTestUserId } });
    await db.booking.deleteMany({ where: { email: TEST_EMAIL } });
    await db.user.deleteMany({ where: { id: waitlistTestUserId } });
    await db.$disconnect();
  });

  it("N simultaneous bookings for the same specialist and slot -> exactly one succeeds", async () => {
    const N = 5;
    const results = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        tryBook(TEST_EMPLOYEE_A, TEST_DATE_1, "10:00", "11:00", `n-race-${i}`)
      )
    );

    const successes = results.filter((r) => r.success);
    const conflicts = results.filter((r) => !r.success && r.error === "CONFLICT");

    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(N - 1);

    const persisted = await db.booking.findMany({
      where: {
        employeeId: TEST_EMPLOYEE_A,
        date: TEST_DATE_1,
        slotStart: "10:00",
        email: TEST_EMAIL,
        status: { in: ["confirmed", "pending"] },
      },
    });
    expect(persisted.length).toBe(1);
  });

  it("a normal booking and a waitlist claim at once -> exactly one wins", async () => {
    const entry = await db.waitlist.create({
      data: {
        userId: waitlistTestUserId,
        employeeId: TEST_EMPLOYEE_A,
        slotStart: "12:00",
        slotEnd: "13:00",
        slotDate: TEST_DATE_2,
        status: "notified",
        claimExpiresAt: new Date(Date.now() + 30 * 60_000),
      },
    });

    const [bookRes, claimRes] = await Promise.all([
      tryBook(TEST_EMPLOYEE_A, TEST_DATE_2, "12:00", "13:00", "direct-vs-claim"),
      tryWaitlistClaim(
        entry.id,
        TEST_EMPLOYEE_A,
        waitlistTestUserId,
        TEST_DATE_2,
        "12:00",
        "13:00"
      ),
    ]);

    const successes = [bookRes, claimRes].filter((r) => r.success);
    const conflicts = [bookRes, claimRes].filter((r) => !r.success && r.error === "CONFLICT");

    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(1);

    const persisted = await db.booking.findMany({
      where: {
        employeeId: TEST_EMPLOYEE_A,
        date: TEST_DATE_2,
        slotStart: "12:00",
        email: TEST_EMAIL,
        status: { in: ["confirmed", "pending"] },
      },
    });
    expect(persisted.length).toBe(1);
  });

  it("overlapping (non-identical) slots for the same specialist also conflict", async () => {
    const [resA, resB] = await Promise.all([
      tryBook(TEST_EMPLOYEE_A, TEST_DATE_3, "14:00", "15:00", "overlap-1"),
      tryBook(TEST_EMPLOYEE_A, TEST_DATE_3, "14:30", "15:30", "overlap-2"),
    ]);

    const successes = [resA, resB].filter((r) => r.success);
    const conflicts = [resA, resB].filter((r) => !r.success && r.error === "CONFLICT");

    expect(successes.length).toBe(1);
    expect(conflicts.length).toBe(1);
  });

  it("two simultaneous bookings for different specialists both succeed (no over-locking)", async () => {
    const [resA, resB] = await Promise.all([
      tryBook(TEST_EMPLOYEE_A, TEST_DATE_4, "16:00", "17:00", "emp-a"),
      tryBook(TEST_EMPLOYEE_B, TEST_DATE_4, "16:00", "17:00", "emp-b"),
    ]);

    expect(resA.success).toBe(true);
    expect(resB.success).toBe(true);
  });
});
