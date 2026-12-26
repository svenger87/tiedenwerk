import { NextRequest, NextResponse } from "next/server";
import { requireSession } from "@/lib/require-session";
import { apiError, logApiError } from "@/lib/api-error";
import { familyDateKey, familyTimeZone } from "@/lib/family-time";
import { addCountdown, removeCountdown } from "@/lib/countdowns";

export const dynamic = "force-dynamic";

/**
 * The countdown card's own add and remove, for the session's family:
 *
 *   POST   /api/countdowns { title, date, icon? }
 *   DELETE /api/countdowns { id }
 *
 * One entry at a time, read and written on the server (lib/countdowns.ts). The
 * card used to send its whole list to /api/settings, so a card whose list had
 * not loaded replaced every countdown with the one just added, and two screens
 * adding at the same moment lost one of the two.
 */
async function change(
  request: NextRequest,
  apply: (familyId: string, body: Record<string, unknown>) => Promise<{ status: number; response: Record<string, unknown> }>,
) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;
  const parsed: unknown = await request.json().catch(() => null);
  const body = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  try {
    const result = await apply(auth.session.familyId, body);
    return NextResponse.json(result.response, { status: result.status });
  } catch (err) {
    await logApiError("countdowns", err);
    return apiError("could not save the countdown", "internal_error");
  }
}

export async function POST(request: NextRequest) {
  return change(request, async (familyId, body) =>
    addCountdown(familyId, body, familyDateKey(new Date(), await familyTimeZone(familyId)), undefined, true));
}

export async function DELETE(request: NextRequest) {
  return change(request, (familyId, body) => removeCountdown(familyId, body.id));
}
