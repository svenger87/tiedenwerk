import { NextRequest, NextResponse } from "next/server";
import { isSupportedLocale } from "@/i18n/locales";
import { idleScreenMessages, weatherStationMessages } from "@/i18n/message-scopes";
import { messagesOf } from "@/i18n/request";

/**
 * The idle screen's words in one language, for a page that is up already
 * (src/i18n/idle-texts.ts). They are the app's own texts and nothing of a
 * family, so there is no session to check: until now every page carried them.
 * `part=station` gives the weather dialog's words about a station instead.
 */
export async function GET(request: NextRequest) {
  const locale = request.nextUrl.searchParams.get("locale");
  if (!isSupportedLocale(locale)) return NextResponse.json({ error: "unsupported locale" }, { status: 400 });
  const part = request.nextUrl.searchParams.get("part") === "station" ? weatherStationMessages : idleScreenMessages;
  return NextResponse.json(part(await messagesOf(locale)), { headers: { "Cache-Control": "no-cache" } });
}
