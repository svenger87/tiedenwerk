import type { CameraConfig } from "@/types/home-assistant";
import { SCHEME } from "@/lib/redact-url";

/**
 * The login out of a camera's address, into the fields that are kept secret.
 *
 * `rtsp://user:pass@camera/live` works, but the address is ordinary family
 * content: every screen reads it and it is in the family backup. The password
 * fields are not (lib/integration-secrets.ts). So wherever a camera setting is
 * saved, read or exported, a password in an address moves out of it, and
 * lib/go2rtc.ts puts it back on the server when the camera is asked.
 *
 * The two addresses of a camera can be two devices, and a login only ever
 * goes where it was typed for. It moves into the Authentication fields
 * (`auth`), which both addresses sign in with, when that changes nothing for
 * the other one's host; otherwise the address keeps it beside them, in
 * `stream_auth` or `snapshot_auth`. An address's own login goes before the
 * fields, as one written into it did.
 *
 * A user name without a password stays where it is.
 */

type Login = { username: string; password: string };
type Camera = Record<string, unknown>;
const ADDRESSES = ["stream", "snapshot"] as const;
const otherOf = { stream: "snapshot", snapshot: "stream" } as const;

/** Source prefixes (`ffmpeg:`), scheme, authority, and the rest from its first `/`, `?` or `#`. */
const ADDRESS = new RegExp(String.raw`^(\s*(?:${SCHEME}:)*?${SCHEME}:\/\/)([^/?#]*)([\s\S]*)$`, "i");
const CERTAIN_HOST = /^(?:\d{1,3}(?:\.\d{1,3}){3}|localhost)$/i;
const DEFAULT_PORT: Record<string, string> = { rtsp: "554", rtsps: "322", http: "80", https: "443" };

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

/**
 * An address read into its parts, and how sure that is.
 *
 * The login ends at the last `@` before the path. A `/`, `?` or `#` typed
 * into a password as is ends the authority early, though: what is left of it
 * is `user:start-of-password`. With a port that is no number that is certain,
 * and the login ends at the last `@` there is. With a number,
 * `rtsp://name:12/34@host` is just as well a path with an `@` in it, on a
 * host called `name`: such an address is `ambiguous`.
 */
function read(address: unknown): { head: string; userinfo: string | null; tail: string; ambiguous: boolean } | null {
  const m = typeof address === "string" ? ADDRESS.exec(address) : null;
  if (!m) return null;
  const [, head, authority, rest] = m;
  const at = authority.lastIndexOf("@");
  const userinfo = at < 0 ? null : authority.slice(0, at);
  const plain = { head, userinfo, tail: authority.slice(at + 1) + rest, ambiguous: false };
  // A second address in the query (`?src=rtsp://…@…`) says nothing about this one.
  if (!rest.includes("@") || rest.includes("://")) return plain;
  // `rtsp://u:p@cam/a@b`: a path with an `@`, or a password with an `@` and a `/`.
  if (userinfo?.includes(":")) return { ...plain, ambiguous: !CERTAIN_HOST.test(plain.tail.split(/[:/?#]/)[0]) };
  const port = /^([^[\]:]*):(.*)$/.exec(authority.slice(at + 1));
  if (!port) return plain;
  if (/^\d*$/.test(port[2])) return { ...plain, ambiguous: !CERTAIN_HOST.test(port[1]) };
  const end = rest.lastIndexOf("@");
  return { head, userinfo: authority + rest.slice(0, end), tail: rest.slice(end + 1), ambiguous: rest.indexOf("@") !== end };
}

/** Whether it cannot be told where the login in an address ends. */
export function ambiguousAddress(address: unknown): boolean {
  return read(address)?.ambiguous ?? false;
}

/** An address and the login typed into it; null when there is no password in it. */
export function loginInAddress(address: unknown): { address: string; login: Login } | null {
  const parts = read(address);
  const colon = parts?.userinfo?.indexOf(":") ?? -1;
  if (!parts?.userinfo || colon < 0 || colon === parts.userinfo.length - 1) return null;
  return {
    address: parts.head + parts.tail,
    login: { username: decode(parts.userinfo.slice(0, colon)), password: decode(parts.userinfo.slice(colon + 1)) },
  };
}

/** The machine an address names: its host, and with scheme and port. */
function machine(address: unknown): { host: string; endpoint: string } | null {
  const parts = read(address);
  const m = parts && /^(\[[^\]]*\]|[^:/?#]*)(?::(\d*))?/.exec(parts.tail);
  if (!m) return null;
  const scheme = parts.head.trim().toLowerCase();
  const host = m[1].toLowerCase();
  const port = m[2] || DEFAULT_PORT[scheme.split(":").at(-2) ?? ""] || "";
  return { host, endpoint: `${scheme}${host}:${port}` };
}

const isLogin = (v: unknown): v is Login =>
  typeof v === "object" && v !== null && Boolean((v as Login).username || (v as Login).password);
const same = (a: Login, b: Login) => a.username === b.username && a.password === b.password;

/** The camera with every password in its addresses moved; the same object when there is none. */
export function moveCameraLogin<T>(camera: T): T {
  if (typeof camera !== "object" || camera === null) return camera;
  const out = { ...camera } as Camera;
  let own = ADDRESSES.flatMap((name) => {
    const found = loginInAddress(out[`${name}_url`]);
    if (!found) return [];
    out[`${name}_url`] = found.address;
    return [{ name, login: found.login }];
  });
  if (own.length === 0) return camera;
  // A login without a user name gave way to the fields (withRtspCredentials).
  if (isLogin(out.auth)) own = own.filter((o) => o.login.username);

  let taken = false;
  for (const { name, login } of own) {
    const other = otherOf[name];
    const otherUrl = out[`${other}_url`];
    const sameHost = !otherUrl || machine(otherUrl)?.host === machine(out[`${name}_url`])?.host;
    const otherUsesFields = Boolean(otherUrl) && !own.some((o) => o.name === other) && !isLogin(out[`${other}_auth`]);
    const fields = isLogin(out.auth) ? out.auth : null;
    if (fields && same(fields, login)) {
      delete out[`${name}_auth`];
    } else if (!taken && sameHost && !(fields && otherUsesFields)) {
      // Digest answers a camera that asks, and sends nothing to one that does not.
      out.auth = { type: "digest", ...(out.auth as object | undefined), ...login };
      delete out[`${name}_auth`];
      taken = true;
    } else {
      out[`${name}_auth`] = login;
    }
  }
  return out as T;
}

const camerasOf = (value: unknown): unknown[] | null => {
  const cameras = (value as { cameras?: unknown } | null | undefined)?.cameras;
  return Array.isArray(cameras) ? cameras : null;
};

/** `value` with each camera changed by `change`; the same value when none is. */
function mapCameras<T>(value: T, change: (camera: unknown) => unknown): T {
  const cameras = camerasOf(value);
  if (!cameras) return value;
  const changed = cameras.map(change);
  return changed.some((c, i) => c !== cameras[i]) ? { ...value, cameras: changed } : value;
}

/** `moveCameraLogin` for a whole `cameras` setting. */
export function moveCameraLogins<T>(value: T): T {
  return mapCameras(value, moveCameraLogin);
}

const cameraIn = (value: unknown, id: unknown) =>
  camerasOf(value)?.find((c) => typeof id === "string" && (c as Camera | null)?.id === id) as Camera | undefined;

/**
 * A save sends an address's own login back masked. When the address now names
 * another machine (scheme, host or port), the stored login is not for it and
 * goes: only one typed with the new address counts.
 */
export function forgetMovedLogins<T>(value: T, previous: unknown, masked: string): T {
  return mapCameras(value, (camera) => {
    const before = cameraIn(previous, (camera as Camera | null)?.id);
    if (!before) return camera;
    const out = { ...(camera as Camera) };
    let changed = false;
    for (const name of ADDRESSES) {
      if ((out[`${name}_auth`] as Login | undefined)?.password !== masked) continue;
      if (machine(out[`${name}_url`])?.endpoint === machine(before[`${name}_url`])?.endpoint) continue;
      delete out[`${name}_auth`];
      changed = true;
    }
    return changed ? out : camera;
  });
}

/** The name of the first camera whose address was changed to an ambiguous one, else null. */
export function newAmbiguousAddress(value: unknown, previous: unknown): string | null {
  for (const camera of (camerasOf(value) ?? []) as (Camera | null)[]) {
    const before = cameraIn(previous, camera?.id);
    for (const name of ADDRESSES) {
      const url = camera?.[`${name}_url`];
      if (url !== before?.[`${name}_url`] && ambiguousAddress(url)) return String(camera?.name ?? camera?.id ?? "?");
    }
  }
  return null;
}

/** The login one of a camera's addresses signs in with: its own, else the fields. */
export function cameraLogin(camera: CameraConfig, address: "stream" | "snapshot"): Login | undefined {
  return camera[`${address}_auth`] ?? camera.auth;
}
