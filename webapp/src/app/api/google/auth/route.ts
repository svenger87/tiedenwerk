import { NextRequest, NextResponse } from "next/server";
import { google } from "@/lib/google-apis";
import { familyMatchesSession, requireSession } from "@/lib/require-session";
import { requireSettingsUnlock } from "@/lib/settings-pin";
import { googleRedirectUri } from "@/lib/google-redirect";
import { encodeGoogleState, googleReturnPath, parseGoogleReturn } from "@/lib/google-return";
import { publicOrigin } from "@/lib/oauth/origin";
import { resolveGoogleClient } from "@/lib/api-keys";
import { CONTACTS_SCOPE } from "@/lib/google-contacts";


const SCOPES = [
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/calendar.events",
];

// GET: Start OAuth flow - redirect to Google
//
// The family_id here is carried through Google and comes back in `state`,
// where the callback uses it to decide whose account the tokens belong to.
// Anyone could therefore start a flow naming someone else's family and, with
// their own Google consent, attach their calendar to that household. It's a
// top-level navigation from a signed-in device, so the session cookie is
// present (SameSite=Lax sends it on GET navigations) and can be checked.
export async function GET(request: NextRequest) {
  const auth = await requireSession(request);
  if (!auth.ok) return auth.response;

  // ?from=setup: started in the first-run wizard, and back there afterwards.
  const from = parseGoogleReturn(request.nextUrl.searchParams.get("from"));

  // The callback stores the account and needs the settings PIN; asked for here
  // too, so nobody goes through Google's screens first. The page it leads back
  // to turns this error into the PIN question.
  const locked = await requireSettingsUnlock(auth.session);
  if (locked) {
    return NextResponse.redirect(
      new URL(`${googleReturnPath(from)}?error=pin_required`, publicOrigin(request.headers, request.nextUrl.origin))
    );
  }

  // The family's own OAuth client from Settings, else the server's
  // (lib/api-keys.ts). The session's family: a family_id that names another
  // is refused below anyway.
  const client = await resolveGoogleClient(auth.session.familyId);
  if (!client) {
    // The settings page renders ?error= codes as a toast; a JSON 500 on a
    // full-page navigation would strand the user on a raw error body.
    return NextResponse.redirect(
      new URL(`${googleReturnPath(from)}?error=not_configured`, publicOrigin(request.headers, request.nextUrl.origin))
    );
  }

  // Get family_id from query params to pass through OAuth state
  const searchParams = request.nextUrl.searchParams;
  const familyId = searchParams.get("family_id");

  if (!familyId) {
    return NextResponse.json(
      { error: "family_id is required" },
      { status: 400 }
    );
  }

  if (!familyMatchesSession(auth.session, familyId)) {
    return NextResponse.json({ error: "not authenticated" }, { status: 401 });
  }

  const oauth2Client = new google.auth.OAuth2(
    client.clientId,
    client.clientSecret,
    // The same address both ways: Google refuses the token exchange otherwise.
    googleRedirectUri(request.headers, request.nextUrl.origin),
  );

  // Create state with family_id for callback
  const state = encodeGoogleState(familyId, from);

  // Birthdays from Google Contacts (#625) need one scope more. It is asked
  // for only when the family turns that on (Settings sends ?contacts=1), so
  // a family that only wants its calendars is never asked to share its
  // contacts. include_granted_scopes keeps what was granted before: a later
  // reconnect for the calendar alone keeps the contacts permission.
  const scope = searchParams.get("contacts") === "1" ? [...SCOPES, CONTACTS_SCOPE] : SCOPES;

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: "offline",
    scope,
    include_granted_scopes: true,
    state,
    prompt: "consent", // Force consent to get refresh token
  });

  return NextResponse.redirect(authUrl);
}
