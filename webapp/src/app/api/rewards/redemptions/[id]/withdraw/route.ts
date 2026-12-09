import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { requireSession } from "@/lib/require-session";
import { withdrawRedemption, type WithdrawStore } from "@/lib/pocket-money/rewards";
import { REWARD_REQUESTED } from "@/lib/notifications/rewards";

export const dynamic = "force-dynamic";

// Family-level by design: any session of the family may take back any of its
// waiting requests (a sibling's too). A shared wall screen has no child
// identity to check, and a withdraw only frees points that were never spent.
// The row is deleted, so no history line remains; a parent push already
// delivered still opens the Rewards page, which no longer shows the request.

// The admin client is untyped for these tables, as in the other reward routes.
type Db = any;

function liveWithdrawStore(db: Db): WithdrawStore {
  return {
    async deletePending(familyId, redemptionId) {
      const { data, error } = await db
        .from("point_redemptions")
        .delete()
        .eq("id", redemptionId)
        .eq("family_id", familyId)
        .eq("status", "pending")
        .select("id");
      if (error) throw new Error(`withdraw: ${error.message}`);
      return (data ?? []).length === 1;
    },
    async statusOf(familyId, redemptionId) {
      const { data, error } = await db
        .from("point_redemptions")
        .select("status")
        .eq("id", redemptionId)
        .eq("family_id", familyId)
        .maybeSingle();
      if (error) throw new Error(`withdraw: ${error.message}`);
      return (data?.status as string | undefined) ?? null;
    },
    async cancelRequestPush(familyId, redemptionId) {
      const { error } = await db
        .from("scheduled_notifications")
        .delete()
        .eq("family_id", familyId)
        .eq("notification_type", REWARD_REQUESTED)
        .eq("related_entity_type", "point_redemption")
        .eq("related_entity_id", redemptionId)
        .eq("processed", false);
      if (error) throw new Error(error.message);
    },
  };
}

/**
 * POST /api/rewards/redemptions/[id]/withdraw
 *
 * A child takes back their own reward request while it still waits for a
 * parent ("Zurückziehen" on /rewards). Needs a session only, like the request
 * itself: it gives back the child's own held points and decides nothing, so
 * it is on e2e/pocket-money-pin.spec.ts's list of the child's own routes. It
 * is a route of its own, not a DELETE beside the parent's PATCH, so the PIN
 * scan reads that file as wholly the parent's.
 *
 * Only a request of the session's family, and only while it is pending: one
 * already approved or denied is 409 already_decided, one withdrawn already
 * (or of another family) 404. The refund happens once however often it is
 * tapped, and a parent approving at the same moment ends in exactly one of
 * the two (lib/pocket-money/rewards.ts withdrawRedemption).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  const result = await withdrawRedemption(liveWithdrawStore(createAdminClient()), {
    familyId: auth.session.familyId,
    redemptionId: id,
  });
  return NextResponse.json(result.body, { status: result.status });
}
