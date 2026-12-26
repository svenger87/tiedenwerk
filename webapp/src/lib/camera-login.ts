import type { CameraConfig } from "@/types/home-assistant";
import { isRtspUrl } from "@/lib/go2rtc";

/**
 * The login out of a camera's address, into the fields that are kept secret.
 *
 * `rtsp://user:pass@camera/live` works, but the address is ordinary family
 * content: every screen reads it and it is in the family backup. The password
 * fields are not (lib/integration-secrets.ts). So wherever a camera setting is
 * saved, read or exported, a password in an address moves to `auth`, and
 * lib/go2rtc.ts puts it back on the server when the camera is asked.
 *
 * Which login goes where follows what each address did with it before:
 *
 * - An rtsp address used its own login over the fields. That stays: if the
 *   fields are free, or nothing else signs in with them, they take it;
 *   otherwise the address keeps its login beside them, in `stream_auth` or
 *   `snapshot_auth`.
 * - An http address with a login in it was never fetched (`fetch` refuses
 *   one), so its login only fills fields that are still empty.
 *
 * A user name without a password is no secret and stays where it is.
 */

type Login = { username: string; password: string };
type Camera = Record<string, unknown>;

/** `%41` → `A`, anything that is no valid escape as typed. */
function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    // One stray `%` must not lose the escapes beside it, nor the password.
    return value.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
  }
}

/** An address and the login typed into it; null when there is no password in it. */
export function loginInAddress(address: unknown): { address: string; login: Login } | null {
  if (typeof address !== "string") return null;
  // The login ends at the last `@` before the path. An address that cannot be
  // read that way (a `/`, `?` or `#` typed into the password) never reached a
  // camera; its login ends at the last `@` there is.
  const m =
    /^(\s*[a-z][a-z0-9+.-]*:\/\/)([^/?#]*)@([\s\S]*)$/i.exec(address) ??
    (URL.canParse(address) ? null : /^(\s*[a-z][a-z0-9+.-]*:\/\/)([\s\S]*)@([\s\S]*)$/i.exec(address));
  if (!m) return null;
  const colon = m[2].indexOf(":");
  if (colon < 0 || colon === m[2].length - 1) return null;
  return {
    address: m[1] + m[3],
    login: { username: decode(m[2].slice(0, colon)), password: decode(m[2].slice(colon + 1)) },
  };
}

const isLogin = (v: unknown): v is Login =>
  typeof v === "object" && v !== null && Boolean((v as Login).username || (v as Login).password);
const same = (a: Login, b: Login) => a.username === b.username && a.password === b.password;

/** The camera with every password in its addresses moved; the same object when there is none. */
export function moveCameraLogin<T>(camera: T): T {
  if (typeof camera !== "object" || camera === null) return camera;
  const out = { ...camera } as Camera;
  const own = (["stream", "snapshot"] as const).flatMap((name) => {
    const found = loginInAddress(out[`${name}_url`]);
    if (!found) return [];
    out[`${name}_url`] = found.address;
    return [{ field: `${name}_auth`, rtsp: isRtspUrl(found.address), login: found.login }];
  });
  if (own.length === 0) return camera;

  // A login without a name gave way to the fields (withRtspCredentials).
  const rtsp = own.filter((o) => o.rtsp && o.login.username);
  // Whether an address signs in with the fields, having no login of its own.
  const fieldsInUse = (["stream", "snapshot"] as const).some((name) => {
    const url = out[`${name}_url`];
    if (typeof url !== "string" || !url) return false;
    if (rtsp.some((o) => o.field === `${name}_auth`)) return false;
    return !isRtspUrl(url) || !isLogin(out[`${name}_auth`]);
  });
  const fields = isLogin(out.auth) ? out.auth : null;
  let auth: Login = fields ?? (rtsp[0] ?? own[0]).login;
  if (fields && !fieldsInUse && rtsp[0]) auth = rtsp[0].login;
  // Digest answers a camera that asks and sends nothing to one that does not.
  out.auth = { type: "digest", ...(out.auth as object | undefined), username: auth.username, password: auth.password };
  for (const { field, login } of rtsp) {
    if (same(login, auth)) delete out[field];
    else out[field] = login;
  }
  return out as T;
}

/** `moveCameraLogin` for a whole `cameras` setting; the same value when nothing moves. */
export function moveCameraLogins<T>(value: T): T {
  const cameras = (value as { cameras?: unknown } | null | undefined)?.cameras;
  if (!Array.isArray(cameras)) return value;
  const moved = cameras.map(moveCameraLogin);
  return moved.some((c, i) => c !== cameras[i]) ? { ...value, cameras: moved } : value;
}

/** The login one of a camera's addresses signs in with: its own, else the fields. */
export function cameraLogin(camera: CameraConfig, address: "stream" | "snapshot"): Login | undefined {
  return camera[`${address}_auth`] ?? camera.auth;
}
