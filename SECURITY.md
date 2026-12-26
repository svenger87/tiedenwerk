# Security policy

## Reporting a vulnerability

If you've found a security issue in Tiedenwerk, please **don't** open a public GitHub issue. Report it privately, in either of two ways:

- on GitHub: the repository's **Security** tab → [**Report a vulnerability**](https://github.com/svenger87/tiedenwerk/security/advisories/new). Only you and the maintainer see it.
- by email: **security@tiedenwerk.com**

I'll acknowledge within 7 days and aim to ship a fix within 30 days for high-severity issues. If you don't hear back, please bump the thread — single-maintainer projects sometimes drop email.

When reporting, include:

- A description of the vulnerability and the impact
- Steps to reproduce, ideally with a minimal repro
- Affected version (commit hash if you've been tracking `main`)
- Any suggested mitigation

## Threat model

Tiedenwerk is designed for **a single trusted home network**. The default security model assumes:

- All devices on the same LAN are trusted
- The database admin credentials and service-role key are protected by the host's filesystem permissions
- The webapp is **not** exposed directly to the public internet

If you put Tiedenwerk on the open internet, you're responsible for adding a reverse proxy with authentication in front of it (Authelia, Authentik, Traefik forward-auth, Cloudflare Access, etc.). The 6-character family join code is intended as a low-friction LAN onboarding mechanism, not as an internet-facing auth boundary.

## What's in scope

- The Next.js webapp (`webapp/src/`) and its API routes (`webapp/src/app/api/`)
- The bundled Docker stack (`webapp/docker/`), including the webapp's forwarding of `/rest/v1` to PostgREST (and its refusal of the `service_role` key from outside) and the serving of uploaded files at `/storage/v1/…`
- Database schema (`webapp/docker/init.sql` + `migrations/*.sql`)
- The auth boundary: a device joins with the family code and receives a server-issued, HttpOnly session cookie; that cookie is exchanged at `/api/session/token` for a short-lived family-scoped JWT, and **row-level security in Postgres enforces isolation** using the `family_id` claim on that token (`webapp/docker/migrations/049_row_level_security.sql`). `service_role` keeps `BYPASSRLS`, so the API routes and cron jobs establish the family server-side instead.

  This changed on 2026-08-04. RLS was previously disabled by design, on the reasoning that Tiedenwerk runs on a trusted home network. That reasoning does not survive publishing the instance: the browser talks to PostgREST directly with the anon key, which is public by design, so with RLS off an unauthenticated request from the internet could read and write every table — including `families.join_code`. If you are running a build from before that date, treat your instance as readable by anyone who can reach it.
- The bootstrap script (`setup.sh`) and helper scripts (`webapp/docker/start.sh`, `webapp/docker/tiedenwerk-self-update.sh`)

## What's out of scope

- Vulnerabilities in upstream dependencies — please report those upstream first
- Self-inflicted misconfigurations (e.g. exposing the stack to the internet without auth, leaking secrets in your own deployment)
- Issues that require physical or network access to the user's home LAN

## Sensitive data Tiedenwerk handles

If something goes wrong, these are the categories at risk:

- **Google OAuth tokens** for Calendar and Contacts sync, and **CalDAV passwords**
- **Home Assistant long-lived access tokens**
- **Immich, Unsplash and OpenWeatherMap API keys**, **Bring! sign-in tokens**, **camera passwords** and the **settings PIN**
- **The install's own secrets**: the database password, the JWT secret and the VAPID push notification keys (host-level: in `webapp/docker/.env` on a git install, in the `secrets/` files on a one-file or all-in-one install)
- **Family events, todos, shopping lists, photos** — the day-to-day household data the app exists to manage

**Credentials are stored unencrypted.** Those a family enters (the first three lines) are in the database table `integration_secrets`, which only the server's own role can read; no screen can. Tiedenwerk does not encrypt the values, so anyone who has the database has them in clear text. Protect database dumps, full backups, copies of the data folder and the disk they are on the way you would protect the passwords themselves. The family backup from Settings → Data & safety (*Download backup*) leaves that table out, but it does hold the family's data and photos.

**The exception: a secret inside an address.** An address you paste is stored as an address, not as a credential. A user name and password typed into a camera's address (`rtsp://user:password@…`), or a calendar feed's secret link, can be read by every screen of the family and are in the family backup. For a camera, leave them out of the address and use the separate user name and password fields (*Authentication*); that password is stored with the other credentials. Keep a family backup private if any address in it carries a secret.

A vulnerability that lets an unauthenticated client read or write any of the above qualifies as high-severity.

## Coordinated disclosure

I'm happy to credit reporters in release notes. Let me know how you'd like to be named, or if you'd prefer to remain anonymous.
