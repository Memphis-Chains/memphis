//! Serwer plików tylko do odczytu dla renderera: `memphis-media://localhost/…`.
//!
//! Renderer pokazuje obrazy, wideo i dźwięk prosto z dysku. Zamiast
//! wkładać megabajty w `data:` URL (pamięć + brak przewijania wideo),
//! WebKit czyta strumień z tego protokołu z obsługą `Range`.
//!
//! Zasady są zasadami narzędzia odczytu: wymagany tier 2 i ta sama para
//! `resolve_path` + `assert_not_blocked` + `assert_within_read_roots`, co
//! w natywnym `memphis_code_read`. Materiał vaulta nigdy nie wychodzi
//! tymi drzwiami, bo ścieżka jest blokowana zanim plik zostanie otwarty.

use std::borrow::Cow;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use memphis_operator::code_read::{
    assert_not_blocked, assert_within_read_roots, resolve_path,
};
use tauri::http::{header, Request, Response, StatusCode};

use crate::policy::Policy;

type Reply = Response<Cow<'static, [u8]>>;

/// Górny limit rozmiaru pliku serwowanego przez protokół.
const MAX_BYTES: u64 = 512 * 1024 * 1024;

fn refuse(code: StatusCode, text: &str) -> Reply {
    Response::builder()
        .status(code)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(Cow::Owned(text.as_bytes().to_vec()))
        .unwrap_or_else(|_| Response::new(Cow::Borrowed(&b"error"[..])))
}

fn decode(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn mime(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        "svg" => "image/svg+xml",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "ogv" => "video/ogg",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "flac" => "audio/flac",
        "m4a" => "audio/mp4",
        "pdf" => "application/pdf",
        "json" => "application/json",
        "txt" | "md" | "log" | "csv" => "text/plain; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// `bytes=start-end`, `bytes=start-`, `bytes=-tail` → (start, end) włącznie.
fn parse_range(value: &str, len: u64) -> Option<(u64, u64)> {
    let spec = value.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (left, right) = spec.split_once('-')?;
    let (start, end) = if left.is_empty() {
        let tail: u64 = right.trim().parse().ok()?;
        if tail == 0 {
            return None;
        }
        (len.saturating_sub(tail), len - 1)
    } else {
        let start: u64 = left.trim().parse().ok()?;
        let end = if right.trim().is_empty() {
            len - 1
        } else {
            right.trim().parse::<u64>().ok()?.min(len - 1)
        };
        (start, end)
    };
    if start > end || end >= len {
        return None;
    }
    Some((start, end))
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

/// Ścieżka z UI: puste albo `~` to katalog domowy, reszta przez zasady
/// odczytu silnika.
fn absolute(input: &str) -> Option<PathBuf> {
    let home = home()?;
    let trimmed = input.trim();
    if trimmed.is_empty() || trimmed == "~" {
        return Some(home);
    }
    Some(resolve_path(trimmed, &home))
}

pub fn serve(policy: &Policy, request: &Request<Vec<u8>>) -> Reply {
    if policy.max() < 2 {
        return refuse(
            StatusCode::FORBIDDEN,
            "Odczyt plików wymaga poziomu uprawnień 2.",
        );
    }
    let raw = request.uri().path();
    let Some(decoded) = decode(raw) else {
        return refuse(StatusCode::BAD_REQUEST, "Nieprawidłowy adres pliku.");
    };
    let Some(resolved) = absolute(&decoded) else {
        return refuse(StatusCode::BAD_REQUEST, "Brak katalogu domowego.");
    };
    if let Err(message) = assert_not_blocked(&resolved) {
        return refuse(StatusCode::FORBIDDEN, &message);
    }
    if let Err(message) = assert_within_read_roots(&resolved) {
        return refuse(StatusCode::FORBIDDEN, &message);
    }
    let Ok(meta) = std::fs::metadata(&resolved) else {
        return refuse(StatusCode::NOT_FOUND, "Plik nie istnieje.");
    };
    if !meta.is_file() {
        return refuse(StatusCode::NOT_FOUND, "To nie jest plik.");
    }
    let len = meta.len();
    if len == 0 {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime(&resolved))
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Cow::Owned(Vec::new()))
            .unwrap_or_else(|_| refuse(StatusCode::INTERNAL_SERVER_ERROR, "błąd"));
    }
    if len > MAX_BYTES {
        return refuse(StatusCode::PAYLOAD_TOO_LARGE, "Plik jest za duży.");
    }
    let range = request
        .headers()
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok());
    let (start, end, partial) = match range {
        Some(spec) => match parse_range(spec, len) {
            Some((start, end)) => (start, end, true),
            None => {
                return Response::builder()
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{len}"))
                    .body(Cow::Borrowed(&b"range"[..]))
                    .unwrap_or_else(|_| refuse(StatusCode::INTERNAL_SERVER_ERROR, "błąd"))
            }
        },
        None => (0, len - 1, false),
    };
    let Ok(mut file) = std::fs::File::open(&resolved) else {
        return refuse(StatusCode::NOT_FOUND, "Nie można otworzyć pliku.");
    };
    if start > 0 && file.seek(SeekFrom::Start(start)).is_err() {
        return refuse(StatusCode::INTERNAL_SERVER_ERROR, "Błąd odczytu.");
    }
    let mut buffer = vec![0u8; (end - start + 1) as usize];
    if file.read_exact(&mut buffer).is_err() {
        return refuse(StatusCode::INTERNAL_SERVER_ERROR, "Błąd odczytu.");
    }
    let mut builder = Response::builder()
        .status(if partial {
            StatusCode::PARTIAL_CONTENT
        } else {
            StatusCode::OK
        })
        .header(header::CONTENT_TYPE, mime(&resolved))
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, buffer.len().to_string())
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    if partial {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{len}"));
    }
    builder
        .body(Cow::Owned(buffer))
        .unwrap_or_else(|_| refuse(StatusCode::INTERNAL_SERVER_ERROR, "błąd"))
}

/// Lista katalogu dla przeglądarki plików w UI.
pub fn listing(input: &str) -> crate::engine::Result<serde_json::Value> {
    use serde_json::json;
    let Some(dir) = absolute(input) else {
        return Err("Brak katalogu domowego.");
    };
    if let Err(_) = assert_within_read_roots(&dir) {
        return Err("Katalog poza dozwolonymi ścieżkami odczytu.");
    }
    let Ok(entries) = std::fs::read_dir(&dir) else {
        return Err("Nie można odczytać katalogu.");
    };
    let mut items: Vec<serde_json::Value> = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        let Ok(meta) = entry.metadata() else { continue };
        let hidden = name.starts_with('.');
        items.push(json!({
            "name": name,
            "path": path.to_string_lossy(),
            "dir": meta.is_dir(),
            "size": if meta.is_dir() { 0 } else { meta.len() },
            "kind": if meta.is_dir() { "dir".to_string() } else { mime(&path).to_string() },
            "hidden": hidden,
        }));
    }
    items.sort_by(|a, b| {
        let da = a["dir"].as_bool().unwrap_or(false);
        let db = b["dir"].as_bool().unwrap_or(false);
        db.cmp(&da).then_with(|| {
            a["name"]
                .as_str()
                .unwrap_or_default()
                .to_ascii_lowercase()
                .cmp(&b["name"].as_str().unwrap_or_default().to_ascii_lowercase())
        })
    });
    items.truncate(2000);
    Ok(json!({
        "path": dir.to_string_lossy(),
        "parent": dir.parent().map(|p| p.to_string_lossy().to_string()),
        "entries": items,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_forms_are_parsed_within_the_file() {
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=100-", 1000), Some((100, 999)));
        assert_eq!(parse_range("bytes=-100", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=999-2000", 1000), Some((999, 999)));
        assert_eq!(parse_range("bytes=1000-", 1000), None);
        assert_eq!(parse_range("bytes=0-1,5-6", 1000), None);
        assert_eq!(parse_range("bytes=-0", 1000), None);
        assert_eq!(parse_range("nonsense", 1000), None);
    }

    #[test]
    fn media_types_follow_the_extension() {
        assert_eq!(mime(Path::new("/a/b.PNG")), "image/png");
        assert_eq!(mime(Path::new("clip.mp4")), "video/mp4");
        assert_eq!(mime(Path::new("song.mp3")), "audio/mpeg");
        assert_eq!(mime(Path::new("noext")), "application/octet-stream");
    }

    #[test]
    fn serve_answers_range_and_refuses_without_tier_two() {
        let dir = std::env::temp_dir().join("memphis-desktop-media-test");
        let _ = std::fs::create_dir_all(&dir);
        let file = dir.join("blob.bin");
        std::fs::write(&file, (0u8..200).collect::<Vec<u8>>()).unwrap();
        let uri = format!("memphis-media://localhost{}", file.to_string_lossy());
        let request = Request::builder()
            .uri(uri.as_str())
            .header(header::RANGE, "bytes=10-19")
            .body(Vec::new())
            .unwrap();
        let reply = serve(&Policy::at(2), &request);
        assert_eq!(reply.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(reply.body().as_ref(), &(10u8..20).collect::<Vec<u8>>()[..]);
        assert_eq!(
            reply.headers().get(header::CONTENT_RANGE).unwrap(),
            "bytes 10-19/200"
        );
        let refused = serve(&Policy::at(0), &request);
        assert_eq!(refused.status(), StatusCode::FORBIDDEN);
        let _ = std::fs::remove_file(&file);
    }

    #[test]
    fn percent_decoding_round_trips_a_path() {
        assert_eq!(
            decode("/home/memphis/Moje%20pliki/a%2Bb.png").as_deref(),
            Some("/home/memphis/Moje pliki/a+b.png")
        );
        assert_eq!(decode("/bad%zz").as_deref(), None);
    }
}
