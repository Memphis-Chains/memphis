//! Candidate writer admission protocol. Normal legacy operation is unchanged
//! when no enrollment marker exists. A private synthetic enrollment requires
//! every participating process to inherit the same writer flock before work.
//! Production enrollment remains blocked until all installed old entrypoints
//! are replaced/quiesced and the actual launcher/service inventory verified.
use crate::{OperatorConfig, OperatorError};
use std::{io::Read, path::PathBuf};

const PROTOCOL_V1: &str = "memphis-writer-admission-v1";
const PROTOCOL_V2: &str = "memphis-writer-admission-v2";
const SURFACES_V1: [&str; 7] = [
    "native-tui",
    "ts-cli",
    "ts-service",
    "worker",
    "backup-runner",
    "wal-checkpoint",
    "chain-integrity",
];
const SURFACES_V2: [&str; 8] = [
    "native-tui",
    "ts-cli",
    "ts-service",
    "worker",
    "backup-runner",
    "wal-checkpoint",
    "chain-integrity",
    "native-desktop",
];
fn refused(message: &str) -> OperatorError {
    OperatorError::Message(format!("writer admission refused: {message}"))
}

#[cfg(unix)]
fn exact_marker(
    marker: &serde_json::Value,
    version: u64,
    protocol: &str,
    surfaces: &[&str],
) -> bool {
    let expected_fixture = serde_json::json!({
        "version": version,
        "scope": "synthetic-fixture-only",
        "protocol": protocol,
        "surfaces": surfaces,
    });
    if marker == &expected_fixture {
        return true;
    }
    let expected_surfaces = serde_json::json!(surfaces);
    marker.as_object().is_some_and(|record| {
        record.len() == 5
            && record.get("version").and_then(serde_json::Value::as_u64) == Some(version)
            && record.get("scope").and_then(serde_json::Value::as_str) == Some("production")
            && record.get("protocol").and_then(serde_json::Value::as_str) == Some(protocol)
            && record.get("surfaces") == Some(&expected_surfaces)
            && record
                .get("enrolled_at")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|value| !value.trim().is_empty() && value.len() <= 64)
    })
}

#[cfg(unix)]
pub fn verify_writer_admission(
    config: &OperatorConfig,
    surface: &str,
) -> Result<(), OperatorError> {
    use std::{
        mem::MaybeUninit,
        os::unix::fs::{MetadataExt, OpenOptionsExt},
    };
    let state = config.data_dir.join("state");
    let marker = state.join("writer-admission.json");
    match std::fs::symlink_metadata(&marker) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            if config.env("MEMPHIS_WRITER_ADMISSION_REQUIRED").is_some()
                || config.env("MEMPHIS_WRITER_ADMISSION_FD").is_some()
            {
                return Err(refused("required enrollment marker missing"));
            }
            return Ok(());
        }
        Err(_) => return Err(refused("enrollment marker inaccessible")),
        Ok(_) => (),
    }
    let uid = unsafe { libc::geteuid() };
    let canonical =
        std::fs::canonicalize(&state).map_err(|_| refused("state directory unavailable"))?;
    if canonical != state {
        return Err(refused("enrollment state directory is not canonical"));
    }
    for dir in [&config.data_dir, &state] {
        let metadata =
            std::fs::symlink_metadata(dir).map_err(|_| refused("fixture directory unavailable"))?;
        if !metadata.is_dir() || metadata.uid() != uid || metadata.mode() & 0o077 != 0 {
            return Err(refused("fixture data/state directory not owner-only"));
        }
    }
    let file = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&marker)
        .map_err(|_| refused("enrollment marker unavailable"))?;
    let meta = file
        .metadata()
        .map_err(|_| refused("enrollment metadata unavailable"))?;
    if !meta.is_file()
        || meta.uid() != uid
        || meta.mode() & 0o077 != 0
        || meta.nlink() != 1
        || meta.len() > 4096
    {
        return Err(refused("unsafe enrollment marker"));
    }
    let mut raw = Vec::new();
    file.take(4097)
        .read_to_end(&mut raw)
        .map_err(|_| refused("enrollment marker unreadable"))?;
    let marker: serde_json::Value =
        serde_json::from_slice(&raw).map_err(|_| refused("malformed enrollment marker"))?;
    // Two exact shapes per protocol version: synthetic fixture enrollment and
    // production enrollment written by the supervisor (it adds `enrolled_at`).
    // v1 carries the seven legacy surfaces; v2 carries those seven in the same
    // order plus `native-desktop`. The marker's own surface list decides
    // admission; mixed, incomplete or reordered lists are never migrated.
    let surfaces: &[&str] = if exact_marker(&marker, 1, PROTOCOL_V1, &SURFACES_V1) {
        &SURFACES_V1
    } else if exact_marker(&marker, 2, PROTOCOL_V2, &SURFACES_V2) {
        &SURFACES_V2
    } else {
        return Err(refused(
            "production enrollment unavailable or incomplete surface inventory",
        ));
    };
    if !surfaces.contains(&surface)
        || config.env("MEMPHIS_WRITER_ADMISSION_SURFACE") != Some(surface)
        || config.env("MEMPHIS_WRITER_ADMISSION_MODE") != Some("shared")
    {
        return Err(refused("writer surface not admitted"));
    }
    let fd = config
        .env("MEMPHIS_WRITER_ADMISSION_FD")
        .and_then(|v| v.parse::<i32>().ok())
        .filter(|fd| *fd > 2 && *fd <= 256)
        .ok_or_else(|| refused("inherited writer descriptor missing"))?;
    let lease = state.join("writers.lock");
    if config
        .env("MEMPHIS_WRITER_ADMISSION_LOCK")
        .map(PathBuf::from)
        != Some(lease.clone())
    {
        return Err(refused("wrong writer lease path"));
    }
    let meta = std::fs::symlink_metadata(&lease).map_err(|_| refused("writer lock unavailable"))?;
    let mut fd_stat = MaybeUninit::<libc::stat>::uninit();
    if unsafe { libc::fstat(fd, fd_stat.as_mut_ptr()) } != 0 {
        return Err(refused("inherited descriptor invalid"));
    }
    let fd_stat = unsafe { fd_stat.assume_init() };
    if !meta.is_file()
        || meta.uid() != uid
        || meta.nlink() != 1
        || meta.mode() & 0o077 != 0
        || meta.dev() != fd_stat.st_dev as u64
        || meta.ino() != fd_stat.st_ino as u64
    {
        return Err(refused(
            "inherited descriptor does not identify private writer lock",
        ));
    }
    // Same open file description as the supervisor; the process keeps it
    // inherited for its entire life. Refuse when exclusive maintenance held.
    if unsafe { libc::flock(fd, libc::LOCK_SH | libc::LOCK_NB) } != 0 {
        return Err(refused("exclusive maintenance holds writer lease"));
    }
    Ok(())
}

#[cfg(not(unix))]
pub fn verify_writer_admission(
    config: &OperatorConfig,
    _surface: &str,
) -> Result<(), OperatorError> {
    if config.data_dir.join("state/writer-admission.json").exists()
        || config.env("MEMPHIS_WRITER_ADMISSION_REQUIRED").is_some()
        || config.env("MEMPHIS_WRITER_ADMISSION_FD").is_some()
    {
        Err(refused("writer-admission protocol requires Unix flock"))
    } else {
        Ok(())
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{
        fs::{self, OpenOptions},
        os::unix::{
            fs::{OpenOptionsExt, PermissionsExt},
            io::AsRawFd,
        },
        time::{SystemTime, UNIX_EPOCH},
    };
    #[test]
    fn native_candidate_requires_matching_shared_fixture_lease_and_refuses_exclusive_maintenance() {
        let root = std::env::temp_dir().join(format!(
            "ogar-writer-native-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        let data = root.join("data");
        let state = data.join("state");
        fs::create_dir_all(&state).unwrap();
        fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
        fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
        let config = |required: bool, fd: i32, surface: &str| {
            let mut vars = vec![
                ("HOME", root.to_string_lossy().to_string()),
                ("MEMPHIS_DATA_DIR", data.to_string_lossy().to_string()),
                ("MEMPHIS_WRITER_ADMISSION_SURFACE", surface.to_string()),
                ("MEMPHIS_WRITER_ADMISSION_MODE", "shared".into()),
                ("MEMPHIS_WRITER_ADMISSION_FD", fd.to_string()),
                (
                    "MEMPHIS_WRITER_ADMISSION_LOCK",
                    state.join("writers.lock").to_string_lossy().to_string(),
                ),
            ];
            if required {
                vars.push(("MEMPHIS_WRITER_ADMISSION_REQUIRED", "1".into()));
            }
            OperatorConfig::from_iter(vars)
        };
        assert!(verify_writer_admission(&config(false, 3, "native-tui"), "native-tui").is_err());
        assert!(verify_writer_admission(&config(true, 3, "native-tui"), "native-tui").is_err());
        let marker = state.join("writer-admission.json");
        fs::write(&marker,serde_json::json!({"version":1,"scope":"synthetic-fixture-only","protocol":PROTOCOL_V1,"surfaces":SURFACES_V1}).to_string()).unwrap();
        fs::set_permissions(&marker, fs::Permissions::from_mode(0o600)).unwrap();
        let lease = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(state.join("writers.lock"))
            .unwrap();
        assert!(verify_writer_admission(
            &config(true, lease.as_raw_fd(), "native-tui"),
            "native-tui"
        )
        .is_ok());
        assert!(
            verify_writer_admission(&config(true, lease.as_raw_fd(), "worker"), "native-tui")
                .is_err()
        );
        assert_eq!(unsafe { libc::flock(lease.as_raw_fd(), libc::LOCK_UN) }, 0);
        let exclusive = OpenOptions::new()
            .read(true)
            .write(true)
            .open(state.join("writers.lock"))
            .unwrap();
        assert_eq!(
            unsafe { libc::flock(exclusive.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
            0
        );
        assert!(verify_writer_admission(
            &config(true, lease.as_raw_fd(), "native-tui"),
            "native-tui"
        )
        .is_err());
        drop(exclusive);
        // Legacy production enrollment: the shape the v1 supervisor
        // writes (it adds enrolled_at). Accepted with the stamp; a production
        // marker without it is refused like any other wrong shape.
        let production = |with_stamp: bool| {
            let mut value = serde_json::json!({
                "version": 1,
                "scope": "production",
                "protocol": PROTOCOL_V1,
                "surfaces": SURFACES_V1,
            });
            if with_stamp {
                value["enrolled_at"] = serde_json::json!("2026-12-29T18:00:00Z");
            }
            value
        };
        fs::write(&marker, production(true).to_string()).unwrap();
        assert!(verify_writer_admission(
            &config(true, lease.as_raw_fd(), "native-tui"),
            "native-tui"
        )
        .is_ok());
        fs::write(&marker, production(false).to_string()).unwrap();
        assert!(verify_writer_admission(
            &config(true, lease.as_raw_fd(), "native-tui"),
            "native-tui"
        )
        .is_err());
        drop(lease);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn v1_v2_exact_markers_and_markerless_fd_rules() {
        let root = std::env::temp_dir().join(format!(
            "ogar-writer-native-matrix-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&root).unwrap();
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).unwrap();
        let data = root.join("data");
        let state = data.join("state");
        fs::create_dir_all(&state).unwrap();
        fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
        fs::set_permissions(&data, fs::Permissions::from_mode(0o700)).unwrap();
        let config = |required: bool, fd: Option<i32>, surface: &str| {
            let mut vars = vec![
                ("HOME", root.to_string_lossy().to_string()),
                ("MEMPHIS_DATA_DIR", data.to_string_lossy().to_string()),
                ("MEMPHIS_WRITER_ADMISSION_SURFACE", surface.to_string()),
                ("MEMPHIS_WRITER_ADMISSION_MODE", "shared".into()),
                (
                    "MEMPHIS_WRITER_ADMISSION_LOCK",
                    state.join("writers.lock").to_string_lossy().to_string(),
                ),
            ];
            if let Some(fd) = fd {
                vars.push(("MEMPHIS_WRITER_ADMISSION_FD", fd.to_string()));
            }
            if required {
                vars.push(("MEMPHIS_WRITER_ADMISSION_REQUIRED", "1".into()));
            }
            OperatorConfig::from_iter(vars)
        };
        assert!(verify_writer_admission(&config(false, None, "native-tui"), "native-tui").is_ok());
        assert!(verify_writer_admission(&config(true, None, "native-tui"), "native-tui").is_err());
        assert!(
            verify_writer_admission(&config(false, Some(9), "native-tui"), "native-tui").is_err()
        );
        let marker_path = state.join("writer-admission.json");
        let write_marker = |value: &serde_json::Value| {
            fs::write(&marker_path, value.to_string()).unwrap();
            fs::set_permissions(&marker_path, fs::Permissions::from_mode(0o600)).unwrap();
        };
        let marker = |version: u64, protocol: &str, surfaces: &[&str], production: bool| {
            let scope = if production {
                "production"
            } else {
                "synthetic-fixture-only"
            };
            let mut value = serde_json::json!({
                "version": version,
                "scope": scope,
                "protocol": protocol,
                "surfaces": surfaces,
            });
            if production {
                value["enrolled_at"] = serde_json::json!("2026-12-29T18:00:00Z");
            }
            value
        };
        let lease = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(state.join("writers.lock"))
            .unwrap();
        let fd = Some(lease.as_raw_fd());
        for production in [false, true] {
            write_marker(&marker(1, PROTOCOL_V1, &SURFACES_V1, production));
            for surface in SURFACES_V1 {
                assert!(verify_writer_admission(&config(true, fd, surface), surface).is_ok());
            }
            assert!(
                verify_writer_admission(&config(true, fd, "native-desktop"), "native-desktop")
                    .is_err()
            );
            assert!(
                verify_writer_admission(&config(true, None, "native-tui"), "native-tui").is_err()
            );
            write_marker(&marker(2, PROTOCOL_V2, &SURFACES_V2, production));
            for surface in SURFACES_V2 {
                assert!(verify_writer_admission(&config(true, fd, surface), surface).is_ok());
            }
        }
        let mut reordered = SURFACES_V2;
        reordered.swap(0, 1);
        let mut fixture_with_stamp = marker(1, PROTOCOL_V1, &SURFACES_V1, false);
        fixture_with_stamp["enrolled_at"] = serde_json::json!("2026-12-29T18:00:00Z");
        let mut production_without_stamp = marker(2, PROTOCOL_V2, &SURFACES_V2, true);
        let _ = production_without_stamp
            .as_object_mut()
            .unwrap()
            .remove("enrolled_at");
        let invalid = [
            marker(1, PROTOCOL_V1, &SURFACES_V2, false),
            marker(2, PROTOCOL_V1, &SURFACES_V1, false),
            marker(2, PROTOCOL_V2, &SURFACES_V1, false),
            marker(1, PROTOCOL_V2, &SURFACES_V2, true),
            marker(2, PROTOCOL_V2, &reordered, true),
            marker(2, PROTOCOL_V2, &SURFACES_V2[..6], true),
            fixture_with_stamp,
            production_without_stamp,
        ];
        for value in invalid {
            write_marker(&value);
            assert!(
                verify_writer_admission(&config(true, fd, "native-tui"), "native-tui").is_err()
            );
        }
        drop(lease);
        let _ = fs::remove_dir_all(root);
    }
}
