import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { requireAuth } from "@/lib/require-auth";
import { getSessionFromRequest } from "@/lib/auth";
import { notifyBooking } from "@/lib/notify";
import { cascadeToNextWaitlisted } from "@/lib/waitlist";
import { getFreeGaps, containsInterval } from "@/lib/scoring-engine";
import { canCompleteBooking, salonDateKey } from "@/lib/booking-time";
import { withEmployeeBookingTransaction, hasOverlappingBooking } from "@/lib/booking-lock";

export const dynamic = "force-dynamic";

/**
 * POST /api/waitlist/[id]/claim
 *
 * When a waitlisted user claims their notified slot:
 * 1. Verify the entry belongs to them and is in "notified" status
 * 2. Check the claim hasn't expired
 * 3. Create a booking for the slot
 * 4. Update waitlist entry status to "claimed"
 * 5. Notify (email + push) via notifyBooking(CONFIRMED)
 *
 * The cascade for an expired claim lives in lib/waitlist.ts so the cron sweep
 * (GET /api/cron/waitlist-expiry) enforces the same deadline for entries nobody
 * ever opens.
 */
export const POST = requireAuth(async (request: Request, context) => {
  const { id } = await context!.params!;
  const session = await getSessionFromRequest(request);
  if (!session) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }

  try {
    // Find the waitlist entry
    const entry = await db.waitlist.findUnique({
      where: { id },
      include: { employee: true },
    });

    if (!entry) {
      return NextResponse.json({ error: "Waitlist entry not found" }, { status: 404 });
    }

    // Ownership check
    if (entry.userId !== session.userId) {
      return NextResponse.json({ error: "Not your waitlist entry" }, { status: 403 });
    }

    // Must be in "notified" status to claim
    if (entry.status !== "notified") {
      return NextResponse.json(
        { error: `Cannot claim — entry status is "${entry.status}"` },
        { status: 400 }
      );
    }

    // Check expiry
    if (entry.claimExpiresAt && new Date() > entry.claimExpiresAt) {
      // Mark as expired and cascade to next user
      await db.waitlist.update({
        where: { id },
        data: { status: "expired" },
      });

      // Notify next person in line for the same window on the same day.
      await cascadeToNextWaitlisted(
        entry.employeeId,
        entry.slotStart,
        entry.slotDate ? salonDateKey(entry.slotDate) : undefined,
        entry.slotEnd
      );

      return NextResponse.json(
        { error: "Claim window expired. The slot has been offered to the next person." },
        { status: 410 }
      );
    }

    // Find the user's details for the booking
    const user = await db.user.findUnique({
      where: { id: session.userId },
      select: { name: true, email: true, whatsappNumber: true },
    });

    if (!user) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    // Find the service (from the original booking that was cancelled)
    // We need to figure out what service to book — use the employee's first assigned service
    // or check if the waitlist entry has a serviceId
    let serviceId = entry.serviceId;
    if (!serviceId) {
      // Fallback: use the first service the employee offers
      const firstAssignment = await db.employeeService.findFirst({
        where: { employeeId: entry.employeeId },
      });
      serviceId = firstAssignment?.serviceId || null;
    }

    const service = serviceId
      ? await db.service.findUnique({ where: { id: serviceId } })
      : null;

    // Determine the booking date: prefer the stored slotDate, fall back to recent cancelled booking
    let bookingDate = entry.slotDate || new Date();
    if (!entry.slotDate) {
      const recentBooking = await db.booking.findFirst({
        where: {
          employeeId: entry.employeeId,
          slotStart: entry.slotStart,
          status: "cancelled",
        },
        orderBy: { updatedAt: "desc" },
      });
      if (recentBooking) {
        bookingDate = recentBooking.date;
      }
    }

    // A claim has to turn the offer into an appointment that can still happen.
    // An entry with no `slotDate` falls back to today, whose start time may
    // already be gone, so the offer would "successfully" book a slot in the
    // past — an appointment nobody can attend and nobody can complete.
    const claimDateKey = salonDateKey(bookingDate);
    if (canCompleteBooking(bookingDate, entry.slotStart)) {
      await db.waitlist.update({
        where: { id },
        data: { status: "expired" },
      });
      await cascadeToNextWaitlisted(
        entry.employeeId,
        entry.slotStart,
        claimDateKey,
        entry.slotEnd
      );

      return NextResponse.json(
        { error: "That appointment time has already passed. It has been offered to the next person in line." },
        { status: 410 }
      );
    }

    // Pre-check availability windows before acquiring the specialist row lock.
    const stillFree = containsInterval(
      await getFreeGaps(entry.employeeId, claimDateKey),
      entry.slotStart,
      entry.slotEnd
    );
    if (!stillFree) {
      await db.waitlist.update({
        where: { id },
        data: { status: "expired" },
      });
      await cascadeToNextWaitlisted(
        entry.employeeId,
        entry.slotStart,
        claimDateKey,
        entry.slotEnd
      );

      return NextResponse.json(
        {
          error:
            "That slot has already been taken. It has been offered to the next person in line.",
        },
        { status: 409 }
      );
    }

    // Acquire the same Employee FOR UPDATE row lock + READ COMMITTED transaction
    // used by POST /api/bookings so a concurrent booking and waitlist claim
    // cannot both pass the overlap check and double-book the specialist.
    const claimOutcome = await withEmployeeBookingTransaction(
      [entry.employeeId],
      async (tx) => {
        const freshEntry = await tx.waitlist.findUnique({ where: { id } });
        if (!freshEntry || freshEntry.status !== "notified") {
          return { outcome: "not_notified" as const, status: freshEntry?.status ?? "missing" };
        }

        if (
          await hasOverlappingBooking(
            tx,
            entry.employeeId,
            bookingDate,
            entry.slotStart,
            entry.slotEnd
          )
        ) {
          await tx.waitlist.update({
            where: { id },
            data: { status: "expired" },
          });
          return { outcome: "conflict" as const };
        }

        const booking = await tx.booking.create({
          data: {
            serviceId: serviceId || null,
            employeeId: entry.employeeId,
            userId: session.userId,
            date: bookingDate,
            timeSlot: entry.slotStart,
            slotStart: entry.slotStart,
            slotEnd: entry.slotEnd,
            name: user.name,
            email: user.email,
            phone: user.whatsappNumber || "",
            price: service?.price || 0,
            status: "confirmed",
          },
        });

        await tx.waitlist.update({
          where: { id },
          data: { status: "claimed" },
        });

        return { outcome: "claimed" as const, booking };
      }
    );

    if (claimOutcome.outcome === "not_notified") {
      return NextResponse.json(
        { error: `Cannot claim — entry status is "${claimOutcome.status}"` },
        { status: 400 }
      );
    }

    if (claimOutcome.outcome === "conflict") {
      await cascadeToNextWaitlisted(
        entry.employeeId,
        entry.slotStart,
        claimDateKey,
        entry.slotEnd
      );

      return NextResponse.json(
        {
          error:
            "That slot has already been taken. It has been offered to the next person in line.",
        },
        { status: 409 }
      );
    }

    const booking = claimOutcome.booking;

    // Notify AFTER both writes committed — idempotent, never throws.
    await notifyBooking(booking.id, "CONFIRMED");

    return NextResponse.json({
      booking,
      message: "Slot claimed successfully! Your booking is confirmed.",
    });
  } catch (error) {
    console.error("Failed to claim waitlist slot:", error);
    return NextResponse.json({ error: "Failed to claim slot" }, { status: 500 });
  }
});
