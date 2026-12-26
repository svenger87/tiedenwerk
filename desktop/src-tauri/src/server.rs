//! The server address: checking it, and the small files the app keeps.
//!
//! Errors are stable keys (`unreachable`, `too-old:1.17.2`, …) that the
//! bundled screens translate; Rust never writes user-facing text.

use serde::Deserialize;
use std::{fs, path::PathBuf, time::Duration};
use tauri::{AppHandle, Manager};
use url::Url;

const MIN_SERVER_MAJOR: u64 = 1;
const MIN_SERVER_MINOR: u64 = 18;
const MAX_ANSWER_BYTES: u64 = 64 * 1024;

#[derive(Deserialize)]
struct Health {
    status: String,
    version: String,
    db: bool,
}

pub(crate) fn normalize(raw: &str) -> Result<Url, String> {
    let trimmed = raw.trim();
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_owned()
    } else {
        format!("http://{trimmed}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| "invalid-address".to_owned())?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("not-an-origin".to_owned());
    }
    Ok(url)
}

pub(crate) fn supported_version(raw: &str) -> bool {
    let mut parts = raw.split(['.', '-']);
    let major = parts.next().and_then(|n| n.parse::<u64>().ok());
    let minor = parts.next().and_then(|n| n.parse::<u64>().ok());
    matches!((major, minor), (Some(major), Some(minor))
        if major > MIN_SERVER_MAJOR || (major == MIN_SERVER_MAJOR && minor >= MIN_SERVER_MINOR))
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "internal".to_owned())
}

/// Why a request got no answer: `certificate` when this computer doesn't trust
/// the server's certificate, else `unreachable`.
fn send_error(error: reqwest::Error) -> String {
    if untrusted_certificate(&error) { "certificate" } else { "unreachable" }.to_owned()
}

fn untrusted_certificate(error: &(dyn std::error::Error + 'static)) -> bool {
    let mut next = Some(error);
    while let Some(cause) = next {
        if matches!(cause.downcast_ref(), Some(rustls::Error::InvalidCertificate(_))) {
            return true;
        }
        // An io::Error's source() skips the error it wraps (often another one).
        next = match cause.downcast_ref::<std::io::Error>().and_then(|e| e.get_ref()) {
            Some(wrapped) => Some(wrapped),
            None => cause.source(),
        };
    }
    false
}

/// An answer from something in front of the server (a proxy) that says the
/// server is away or busy, not what it is.
fn not_now(status: reqwest::StatusCode) -> bool {
    status.is_server_error() || status.as_u16() == 429
}

/// An answer is a few hundred bytes; read no more than 64 KB of whatever
/// answers at the address.
async fn read_capped(mut response: reqwest::Response) -> Result<Vec<u8>, String> {
    if response.content_length().is_some_and(|n| n > MAX_ANSWER_BYTES) {
        return Err("not-tiedenwerk".to_owned());
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "unreachable".to_owned())? {
        body.extend_from_slice(&chunk);
        if body.len() as u64 > MAX_ANSWER_BYTES {
            return Err("not-tiedenwerk".to_owned());
        }
    }
    Ok(body)
}

/// Checks `/api/health`. Ok carries the server's version.
pub(crate) async fn probe(url: &Url) -> Result<String, String> {
    let client = client()?;
    let health_url = url
        .join("api/health")
        .map_err(|_| "invalid-address".to_owned())?;
    let response = client
        .get(health_url)
        .send()
        .await
        .map_err(send_error)?;
    if !response.status().is_success() {
        return Err(if not_now(response.status()) {
            "not-ready".to_owned()
        } else {
            "not-tiedenwerk".to_owned()
        });
    }
    let body = read_capped(response).await?;
    let health: Health = serde_json::from_slice(&body).map_err(|_| "not-tiedenwerk".to_owned())?;
    if !health.db || !matches!(health.status.as_str(), "ok" | "degraded") {
        return Err("not-ready".to_owned());
    }
    if !supported_version(&health.version) {
        return Err(format!("too-old:{}", health.version));
    }
    Ok(health.version)
}

// ------------------------------------------------------------ identity

/// What the server signs before the challenge (webapp/src/lib/server-identity.ts).
const IDENTITY_CONTEXT: &str = "tiedenwerk-server-identity-v1:";
/// What it signs before the challenge and its address list (RFC-025 §3.5).
const ADDRESSES_CONTEXT: &str = "tiedenwerk-server-addresses-v1:";
/// The server publishes at most this many; a longer list is not taken.
const MAX_ADDRESSES: usize = 8;

#[derive(Deserialize)]
struct IdentityAnswer {
    version: u32,
    key: String,
    signature: String,
    /// The addresses the server is reachable at (§3.5); an older server
    /// sends none.
    #[serde(default)]
    addresses: Option<Vec<String>>,
    #[serde(default, rename = "addressesSignature")]
    addresses_signature: Option<String>,
}

/// A server that proved its key, and the addresses it lists for itself,
/// when it sent a list signed with that key over this challenge.
pub(crate) struct Proven {
    pub key: String,
    pub addresses: Option<Vec<Url>>,
}

/// Asks the server to sign a fresh challenge with its identity key
/// (RFC-025 §4) and checks the signature. Ok carries the key (base64url).
/// Errors: `identity-invalid` (a wrong signature) says another machine is
/// answering. Every other one says nothing about whose server it is:
/// `unreachable`, `certificate`, `not-ready` (a proxy's 502 and the like) and
/// `no-identity` (some other answer: no key there, or a proxy's own page).
pub(crate) async fn identity(url: &Url) -> Result<String, String> {
    identity_proven(url).await.map(|proven| proven.key)
}

/// Whether an error of `identity` proves that another machine answers.
pub(crate) fn is_another_server(error: &str) -> bool {
    error == "identity-invalid"
}

/// `identity`, with the server's own address list (RFC-025 §3.5).
pub(crate) async fn identity_proven(url: &Url) -> Result<Proven, String> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    use ed25519_dalek::{Signature, VerifyingKey};
    let mut random = [0u8; 32];
    getrandom::getrandom(&mut random).map_err(|_| "internal".to_owned())?;
    let challenge = URL_SAFE_NO_PAD.encode(random);
    let mut ask = url
        .join("api/desktop/identity")
        .map_err(|_| "invalid-address".to_owned())?;
    ask.query_pairs_mut().append_pair("challenge", &challenge);
    let response = client()?
        .get(ask)
        .send()
        .await
        .map_err(send_error)?;
    if not_now(response.status()) {
        return Err("not-ready".to_owned());
    }
    if response.status().as_u16() != 200 {
        return Err("no-identity".to_owned());
    }
    let body = read_capped(response).await.map_err(|e| {
        if e == "unreachable" { e } else { "no-identity".to_owned() }
    })?;
    let answer: IdentityAnswer =
        serde_json::from_slice(&body).map_err(|_| "no-identity".to_owned())?;
    if answer.version != 1 {
        return Err("no-identity".to_owned());
    }
    let key: [u8; 32] = URL_SAFE_NO_PAD
        .decode(&answer.key)
        .ok()
        .and_then(|k| k.try_into().ok())
        .ok_or("identity-invalid")?;
    let signature: [u8; 64] = URL_SAFE_NO_PAD
        .decode(&answer.signature)
        .ok()
        .and_then(|s| s.try_into().ok())
        .ok_or("identity-invalid")?;
    let key = VerifyingKey::from_bytes(&key).map_err(|_| "identity-invalid".to_owned())?;
    key.verify_strict(
        format!("{IDENTITY_CONTEXT}{challenge}").as_bytes(),
        &Signature::from_bytes(&signature),
    )
    .map_err(|_| "identity-invalid".to_owned())?;
    let addresses = signed_addresses(&key, &challenge, answer.addresses, answer.addresses_signature);
    Ok(Proven { key: answer.key, addresses })
}

/// The server's address list, when it is signed with `key` over this
/// challenge; otherwise none (an older server, or something on the way
/// that changed it: the list kept from before stays). Entries that are not
/// origins are dropped after the check, which covers the list as sent.
fn signed_addresses(
    key: &ed25519_dalek::VerifyingKey,
    challenge: &str,
    addresses: Option<Vec<String>>,
    signature: Option<String>,
) -> Option<Vec<Url>> {
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    let (addresses, signature) = (addresses?, signature?);
    if addresses.len() > MAX_ADDRESSES || addresses.iter().any(|a| a.contains('\n')) {
        return None;
    }
    let signature: [u8; 64] = URL_SAFE_NO_PAD.decode(signature).ok()?.try_into().ok()?;
    let message = format!("{ADDRESSES_CONTEXT}{challenge}\n{}", addresses.join("\n"));
    key.verify_strict(message.as_bytes(), &ed25519_dalek::Signature::from_bytes(&signature)).ok()?;
    let mut out: Vec<Url> = Vec::new();
    for address in &addresses {
        if let Ok(url) = normalize(address) {
            if !out.iter().any(|u| u.origin() == url.origin()) {
                out.push(url);
            }
        }
    }
    Some(out)
}

/// The addresses kept for the pinned server: its key on the first line, then
/// one address per line. A list kept for another key is no list.
pub(crate) fn parse_known(stored: Option<&str>, key: &str) -> Vec<Url> {
    let Some(stored) = stored else { return Vec::new() };
    let mut lines = stored.lines();
    if lines.next().map(str::trim) != Some(key) {
        return Vec::new();
    }
    lines.filter_map(|line| normalize(line).ok()).take(MAX_ADDRESSES).collect()
}

fn known_text(key: &str, addresses: &[Url]) -> String {
    std::iter::once(key).chain(addresses.iter().map(Url::as_str)).collect::<Vec<_>>().join("\n")
}

/// Keeps the list the pinned server just sent (signed, its key proven),
/// replacing the one before, so an address the server stopped listing is
/// forgotten. Written only when it changed: this runs on every check.
pub(crate) fn remember_addresses(app: &AppHandle, key: &str, addresses: &[Url]) {
    let text = known_text(key, addresses);
    if read(app, KNOWN_ADDRESSES_FILE).as_deref() != Some(text.as_str()) {
        let _ = write(app, KNOWN_ADDRESSES_FILE, &text);
        crate::shell::trace("addresses-kept", serde_json::json!({ "count": addresses.len() }));
    }
}

/// What the app knows about a server's key.
#[derive(Debug, PartialEq)]
pub(crate) enum Pin {
    /// Never seen this server: its first key is trusted (and kept).
    New,
    Same,
    Changed,
}

/// The kept key is per server: `<origin> <key>`.
pub(crate) fn pin_state(app: &AppHandle, url: &Url, key: &str) -> Pin {
    compare_pin(read(app, IDENTITY_FILE).as_deref(), url, key)
}

fn compare_pin(stored: Option<&str>, url: &Url, key: &str) -> Pin {
    let origin = url.origin().ascii_serialization();
    match stored.and_then(|line| line.split_once(' ')) {
        Some((o, k)) if o == origin && k == key => Pin::Same,
        Some((o, _)) if o == origin => Pin::Changed,
        _ => Pin::New,
    }
}

/// The key pinned here, whatever origin it was pinned for.
pub(crate) fn pinned_key(app: &AppHandle) -> Option<String> {
    read(app, IDENTITY_FILE)?.split_once(' ').map(|(_, key)| key.to_owned())
}

/// The pinned server answered at another address with the same key (a new
/// IP from the router): the key moves there, and so does this PC's yes to
/// being its wall screen.
pub(crate) fn moved(app: &AppHandle, to: &Url, key: &str) -> Result<(), String> {
    let from = read(app, IDENTITY_FILE).and_then(|l| l.split_once(' ').map(|(o, _)| o.to_owned()));
    if from.is_some() && read(app, WALL_SCREEN_CONFIRMED_FILE) == from {
        write(app, WALL_SCREEN_CONFIRMED_FILE, &to.origin().ascii_serialization())?;
    }
    pin(app, to, key)
}

pub(crate) fn pin(app: &AppHandle, url: &Url, key: &str) -> Result<(), String> {
    write(app, IDENTITY_FILE, &format!("{} {key}", url.origin().ascii_serialization()))
}

/// A file in the app's settings folder.
pub(crate) fn file(app: &AppHandle, name: &str) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(name))
}

/// Whether this PC was last a wall screen, read without the app: the
/// supervisor (watchdog.rs) has none. The folder is `app_config_dir`'s.
pub(crate) fn was_wall_screen() -> bool {
    let var = |name: &str| std::env::var_os(name).map(PathBuf::from).filter(|p| p.is_absolute());
    let config = if cfg!(windows) {
        var("APPDATA")
    } else {
        var("XDG_CONFIG_HOME").or_else(|| var("HOME").map(|home| home.join(".config")))
    };
    crate::shell::kiosk_supported()
        && config
            .and_then(|dir| fs::read_to_string(dir.join("de.tiedenwerk.desktop").join(MODE_FILE)).ok())
            .is_some_and(|mode| mode.trim() == "kiosk")
}

pub(crate) fn read(app: &AppHandle, name: &str) -> Option<String> {
    fs::read_to_string(file(app, name)?)
        .ok()
        .map(|value| value.trim().to_owned())
}

pub(crate) fn write(app: &AppHandle, name: &str, value: &str) -> Result<(), String> {
    let path = file(app, name).ok_or("internal")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|_| "cannot-save".to_owned())?;
    }
    fs::write(path, value).map_err(|_| "cannot-save".to_owned())
}

pub(crate) fn remove(app: &AppHandle, name: &str) {
    if let Some(path) = file(app, name) {
        let _ = fs::remove_file(path);
    }
}

pub(crate) const SERVER_FILE: &str = "server-url";
pub(crate) const MODE_FILE: &str = "window-mode";
pub(crate) const GEOMETRY_FILE: &str = "window-geometry.json";
pub(crate) const AUTOSTART_CHOICE_FILE: &str = "autostart-choice";
pub(crate) const STRICT_LINKS_FILE: &str = "strict-links";
/// The server key kept from the first connection (`<origin> <key>`).
pub(crate) const IDENTITY_FILE: &str = "server-identity";
/// The pinned server's own addresses (RFC-025 §3.5): its key, then one per line.
pub(crate) const KNOWN_ADDRESSES_FILE: &str = "server-addresses";
/// The server this PC was confirmed as a wall screen for, here, on the PC.
pub(crate) const WALL_SCREEN_CONFIRMED_FILE: &str = "wall-screen-confirmed";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_server_origins_only() {
        assert_eq!(
            normalize(" nas.lan:3001 ").unwrap().as_str(),
            "http://nas.lan:3001/"
        );
        assert!(normalize("https://home.example/").is_ok());
        for bad in [
            "file:///etc/passwd",
            "https://user:pass@home.example",
            "https://home.example/path",
            "https://home.example/?q=1",
        ] {
            assert!(normalize(bad).is_err(), "accepted {bad}");
        }
    }

    #[test]
    fn a_kept_key_is_per_server() {
        let home = Url::parse("http://nas.lan:3001/").unwrap();
        assert_eq!(compare_pin(None, &home, "K"), Pin::New);
        assert_eq!(compare_pin(Some("http://nas.lan:3001 K"), &home, "K"), Pin::Same);
        assert_eq!(compare_pin(Some("http://nas.lan:3001 K"), &home, "X"), Pin::Changed);
        // Another server's key says nothing about this one.
        assert_eq!(compare_pin(Some("http://other.lan:3001 K"), &home, "X"), Pin::New);
        assert_eq!(compare_pin(Some("https://nas.lan:3001 K"), &home, "X"), Pin::New);
        assert_eq!(compare_pin(Some("garbage"), &home, "X"), Pin::New);
    }

    fn signer(seed: u8) -> (ed25519_dalek::SigningKey, ed25519_dalek::VerifyingKey) {
        let signing = ed25519_dalek::SigningKey::from_bytes(&[seed; 32]);
        let verifying = signing.verifying_key();
        (signing, verifying)
    }

    fn sign_list(signing: &ed25519_dalek::SigningKey, challenge: &str, list: &[&str]) -> String {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        use ed25519_dalek::Signer;
        let message = format!("{ADDRESSES_CONTEXT}{challenge}\n{}", list.join("\n"));
        URL_SAFE_NO_PAD.encode(signing.sign(message.as_bytes()).to_bytes())
    }

    #[test]
    fn an_address_list_counts_only_signed_by_the_key_over_this_challenge() {
        let (signing, key) = signer(1);
        let list = ["http://nas.tail1234.ts.net:3001", "https://family.example", "not an address"];
        let owned = || Some(list.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let good = sign_list(&signing, "C1", &list);
        let got = signed_addresses(&key, "C1", owned(), Some(good.clone())).unwrap();
        assert_eq!(
            got.iter().map(Url::as_str).collect::<Vec<_>>(),
            ["http://nas.tail1234.ts.net:3001/", "https://family.example/"]
        );
        // Another challenge (a replayed answer), another key, a changed list:
        // no list, so the kept one stays.
        assert!(signed_addresses(&key, "C2", owned(), Some(good.clone())).is_none());
        let (other, _) = signer(2);
        assert!(signed_addresses(&key, "C1", owned(), Some(sign_list(&other, "C1", &list))).is_none());
        let mut added = owned().unwrap();
        added.push("http://relay.lan:3001".into());
        assert!(signed_addresses(&key, "C1", Some(added), Some(good.clone())).is_none());
        // A server before §3.5 sends neither.
        assert!(signed_addresses(&key, "C1", None, None).is_none());
        assert!(signed_addresses(&key, "C1", owned(), None).is_none());
        // An empty list is a list (the admin removed every address).
        let empty = sign_list(&signing, "C1", &[]);
        assert_eq!(signed_addresses(&key, "C1", Some(vec![]), Some(empty)).unwrap(), vec![]);
    }

    #[test]
    fn a_kept_list_belongs_to_its_key() {
        let a = Url::parse("http://nas.tail1234.ts.net:3001/").unwrap();
        let b = Url::parse("https://family.example/").unwrap();
        let text = known_text("K", &[a.clone(), b.clone()]);
        assert_eq!(parse_known(Some(&text), "K"), vec![a, b]);
        assert!(parse_known(Some(&text), "X").is_empty());
        assert!(parse_known(None, "K").is_empty());
        assert!(parse_known(Some(""), "K").is_empty());
        assert_eq!(parse_known(Some("K\nfile:///etc/passwd\nnas.lan:3001"), "K").len(), 1);
    }

    /// A server that gives every request the same answer.
    fn answering(status: &str, body: &str) -> Url {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let answer = format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { return };
                let _ = stream.read(&mut [0u8; 4096]);
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        url
    }

    #[test]
    fn a_proxy_without_its_server_is_a_server_not_ready_yet() {
        let probed = |status: &str| {
            tauri::async_runtime::block_on(probe(&answering(status, "<h1>proxy</h1>"))).unwrap_err()
        };
        for status in ["429 Too Many", "500 Error", "502 Bad Gateway", "503 Away", "504 Timeout"] {
            assert_eq!(probed(status), "not-ready", "{status}");
        }
        assert_eq!(probed("404 Not Found"), "not-tiedenwerk");
        assert_eq!(probed("200 OK"), "not-tiedenwerk");
    }

    #[test]
    fn only_a_wrong_signature_proves_another_server() {
        let asked = |status: &str, body: &str| {
            tauri::async_runtime::block_on(identity(&answering(status, body))).unwrap_err()
        };
        for status in ["302 Found", "404 Not Found", "429 Too Many", "500 Error", "502 Bad Gateway", "503 Away"] {
            let error = asked(status, "<h1>proxy</h1>");
            assert!(!is_another_server(&error), "{status}: {error}");
        }
        let error = asked("200 OK", "<h1>starting</h1>");
        assert!(!is_another_server(&error), "a page instead of the answer: {error}");

        // A key, and a signature over something else than our challenge.
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        use ed25519_dalek::Signer;
        let (signing, key) = signer(3);
        let body = serde_json::json!({
            "version": 1,
            "key": URL_SAFE_NO_PAD.encode(key.to_bytes()),
            "signature": URL_SAFE_NO_PAD.encode(signing.sign(b"another challenge").to_bytes()),
        });
        assert!(is_another_server(&asked("200 OK", &body.to_string())));
    }

    #[test]
    fn a_certificate_this_computer_does_not_trust_has_its_own_error() {
        let refused = std::io::Error::other(rustls::Error::InvalidCertificate(
            rustls::CertificateError::UnknownIssuer,
        ));
        // Wrapped twice, as the connector hands it on.
        assert!(untrusted_certificate(&std::io::Error::other(refused)));
        assert!(!untrusted_certificate(&std::io::Error::other(rustls::Error::HandshakeNotComplete)));
        assert!(!untrusted_certificate(&std::io::Error::from(std::io::ErrorKind::ConnectionRefused)));
    }

    #[test]
    fn requires_supported_server_generation() {
        assert!(!supported_version("1.17.9"));
        assert!(supported_version("1.18.0-rc.3"));
        assert!(supported_version("2.0.0"));
        assert!(!supported_version("not-a-version"));
    }
}
