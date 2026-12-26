/**
 * This server's VAPID keys. Apart from push-sender.ts, which opens
 * connections, so the public key route does not import a client for them.
 */

/**
 * Read VAPID keys from the runtime environment, at call time.
 *
 * Through `env`, never as `process.env.NEXT_PUBLIC_*`: Next replaces that
 * expression at build time with whatever the build machine had, in server
 * code too, so a baked public key could pair with another install's private
 * one. The entrypoint may also take these from the secrets store at start
 * (image/secrets-store.mjs), which no build can know.
 */
export function getVapidConfig(env: Record<string, string | undefined> = process.env) {
  // Try VAPID_PUBLIC_KEY first (server-only), fall back to NEXT_PUBLIC_ variant
  const publicKey = env.VAPID_PUBLIC_KEY || env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = env.VAPID_PRIVATE_KEY;
  const subject = env.VAPID_SUBJECT || "mailto:admin@example.com";
  return { publicKey, privateKey, subject };
}

/**
 * Check if VAPID keys are configured
 */
export function isVapidConfigured(): boolean {
  const { publicKey, privateKey } = getVapidConfig();
  return !!(publicKey && privateKey);
}

/**
 * Get the public VAPID key (for client-side subscription)
 */
export function getPublicVapidKey(): string | null {
  const { publicKey } = getVapidConfig();
  return publicKey || null;
}
