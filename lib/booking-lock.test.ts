import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const { mockTx, mockDb } = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    booking: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  };
  return {
    mockTx: tx,
    mockDb: {
      $transaction: vi.fn((fn: (t: typeof tx) => Promise<unknown>, _opts?: unknown) => fn(tx)),
    },
  };
});

vi.mock("@/lib/db", () => ({ db: mockDb }));

import {
  BOOKING_TX_OPTIONS,
  isMySqlDeadlockError,
  lockEmployeesForUpdate,
  withEmployeeBookingTransaction,
} from "./booking-lock";

describe("booking-lock helper", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDb.$transaction.mockImplementation((fn: (tx: typeof mockTx) => Promise<unknown>) =>
      fn(mockTx)
    );
    mockTx.$queryRaw.mockResolvedValue([]);
  });

  it("uses ReadCommitted isolation with explicit maxWait and timeout", () => {
    expect(BOOKING_TX_OPTIONS.isolationLevel).toBe(Prisma.TransactionIsolationLevel.ReadCommitted);
    expect(BOOKING_TX_OPTIONS.maxWait).toBeGreaterThan(0);
    expect(BOOKING_TX_OPTIONS.timeout).toBeGreaterThan(0);
  });

  it("locks employee rows in sorted, deduplicated order", async () => {
    await lockEmployeesForUpdate(mockTx as any, ["emp-b", "emp-a", "emp-b"]);
    expect(mockTx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(mockTx.$queryRaw.mock.calls[0][1]).toBe("emp-a");
    expect(mockTx.$queryRaw.mock.calls[1][1]).toBe("emp-b");
  });

  it("detects Prisma P2034 and MySQL 1213 deadlock errors", () => {
    expect(isMySqlDeadlockError({ code: "P2034" })).toBe(true);
    expect(isMySqlDeadlockError({ meta: { code: "1213" } })).toBe(true);
    expect(isMySqlDeadlockError(new Error("Deadlock found when trying to get lock"))).toBe(true);
    expect(isMySqlDeadlockError(new Error("CONFLICT"))).toBe(false);
  });

  it("retries on deadlock and succeeds on subsequent attempt", async () => {
    mockDb.$transaction
      .mockRejectedValueOnce({ code: "P2034" })
      .mockImplementationOnce((fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx));

    const result = await withEmployeeBookingTransaction(["emp-a"], async () => "ok");
    expect(result).toBe("ok");
    expect(mockDb.$transaction).toHaveBeenCalledTimes(2);
    expect(mockDb.$transaction.mock.calls[0][1]).toEqual(BOOKING_TX_OPTIONS);
  });
});
