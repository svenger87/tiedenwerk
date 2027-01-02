import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/db/server";
import { errorText } from "@/lib/api-error";
import { requireCronAuth } from "@/lib/cron-auth";
import { recordJobRun } from "@/lib/job-runs";
import { sendDueMails } from "@/lib/email/deliver";
import { queueDueMails } from "@/lib/email/queue";

export const dynamic = "force-dynamic";

/**
 * POST /api/cron/process-email-notifications
 * Runs every 30 seconds (lib/schedule/jobs.ts), beside process-notifications
 * and independent of it: decides for each notification that has come due who
 * gets it by mail (lib/email/queue.ts), then sends the mails whose turn it is
 * (lib/email/deliver.ts).
 *
 * A mail that did not go out is not a failed run: it is counted, logged and
 * tried again. A database that does not answer is.
 */
export async function POST(request: NextRequest) {
  const denied = await requireCronAuth(request);
  if (denied) return denied;
  return recordJobRun("process-email-notifications", () => run());
}

async function run(): Promise<Response> {
  const db = createAdminClient();
  let queued = 0;
  let queueFailed = false;
  try {
    queued = await queueDueMails(db, new Date());
  } catch (error) {
    // What is queued already can still go out.
    queueFailed = true;
    console.error("[process-email-notifications] Could not queue:", errorText(error));
  }
  try {
    const totals = await sendDueMails(db);
    return NextResponse.json({ queued, ...totals }, { status: queueFailed ? 500 : 200 });
  } catch (error) {
    console.error("[process-email-notifications] Could not send:", errorText(error));
    return NextResponse.json({ error: "Failed to send mails", queued }, { status: 500 });
  }
}
