import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { requireSession } from "@/lib/require-session";
import { withdrawRedemption, type WithdrawStore } from "@/lib/pocket-money/rewards";

export const dynamic = "force-dynamic";

// The admin client is typed, but a filter on a list of ids reads as plainly untyped here.
type Db = any;

/** The family's account ids: a request is the family's when its account is. */
async function familyAccounts(db: Db, familyId: string): Promise<string[]> {
  const { data, error } = await db.from("pocket_money_accounts").select("id").eq("family_id", familyId);
  if (error) throw new Error(`withdraw: ${error.message}`);
  return ((data ?? []) as { id: string }[]).map((a) => a.id);
}

function liveStore(db: Db): WithdrawStore {
  return {
    async deletePending(familyId, requestId) {
      const accounts = await familyAccounts(db, familyId);
      if (accounts.length === 0) return false;
      const { data, error } = await db
        .from("pocket_money_withdrawal_requests")
        .delete()
        .eq("id", requestId)
        .eq("status", "pending")
        .in("account_id", accounts)
        .select("id");
      if (error) throw new Error(`withdraw: ${error.message}`);
      return (data ?? []).length === 1;
    },
    async statusOf(familyId, requestId) {
      const accounts = await familyAccounts(db, familyId);
      if (accounts.length === 0) return null;
      const { data, error } = await db
        .from("pocket_money_withdrawal_requests")
        .select("status")
        .eq("id", requestId)
        .in("account_id", accounts)
        .maybeSingle();
      if (error) throw new Error(`withdraw: ${error.message}`);
      return (data?.status as string | undefined) ?? null;
    },
    // Money requests send no push of their own: nothing to drop.
    async cancelRequestPush() {},
  };
}

/**
 * POST /api/pocket-money/withdrawal-requests/[id]/withdraw
 *
 * A child takes back a money request while it still waits for a
 * parent ("Zurückziehen" on the Taschengeld page; owner's decision,
 * 2026-12-11, as on the Rewards page). Needs a session only, like the request
 * itself: a waiting request has booked nothing, so removing it moves no money
 * and decides nothing. It is scoped to the family, not to the child: a device
 * of the family has no "who am I", so a sibling's screen can withdraw a
 * waiting request too, as on /rewards and on the shared kitchen screen. It is on e2e/pocket-money-pin.spec.ts's list of the
 * child's own routes, and a route of its own beside the parent's PATCH so the
 * PIN scan reads that file as wholly the parent's.
 *
 * One DELETE that matches the row only while it is pending and only on an
 * account of the session's family: answered already is 409 already_decided,
 * withdrawn already or another family's is 404. Against a parent's approval
 * at the same moment, decide_pocket_money_withdrawal holds the row FOR
 * UPDATE, so exactly one of the two takes effect (withdrawRedemption).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  try {
    const result = await withdrawRedemption(liveStore(createAdminClient()), {
      familyId: auth.session.familyId,
      redemptionId: id,
    });
    return NextResponse.json(result.body, { status: result.status });
  } catch (err) {
    console.error("[pocket-money] withdraw:", err);
    return NextResponse.json({ error: "could not withdraw the request" }, { status: 500 });
  }
}
