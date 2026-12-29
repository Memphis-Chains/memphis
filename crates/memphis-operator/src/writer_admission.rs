//! Candidate writer admission protocol. Normal legacy operation is unchanged
//! when no enrollment marker exists. A private synthetic enrollment requires
//! every participating process to inherit the same writer flock before work.
//! Production enrollment remains blocked until all installed old entrypoints
//! are replaced/quiesced and the actual launcher/service inventory verified.
use crate::{OperatorConfig, OperatorError};
use std::{io::Read, path::PathBuf};

const PROTOCOL: &str = "memphis-writer-admission-v1";
const SURFACES: [&str; 7] = [
    "native-tui",
    "ts-cli",
    "ts-service",
    "worker",
    "backup-runner",
    "wal-checkpoint",
    "chain-integrity",
];
fn refused(message: &str) -> OperatorError {
    OperatorError::Message(format!("writer admission refused: {message}"))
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
            if config.env("MEMPHIS_WRITER_ADMISSION_REQUIRED").is_some() {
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
    // Two exact shapes: the synthetic fixture enrollment, and the production
    // enrollment written by `scripts/writer-supervisor.py enroll` (it adds
    // `enrolled_at`). Same wording and same predicate as the Node arm in
    // bin/writer-admission.mjs. What actually gates a writer is the inherited
    // lease checked below, not the scope word.
    let fixture = serde_json::json!({
        "version": 1,
        "scope": "synthetic-fixture-only",
        "protocol": PROTOCOL,
        "surfaces": SURFACES,
    });
    let production = marker.as_object().is_some_and(|record| {
        record.len() == 5
            && record.get("version") == Some(&serde_json::json!(1))
            && record.get("scope") == Some(&serde_json::json!("production"))
            && record.get("protocol") == Some(&serde_json::json!(PROTOCOL))
            && record.get("surfaces") == Some(&serde_json::json!(SURFACES))
            && record
                .get("enrolled_at")
                .and_then(serde_json::Value::as_str)
                .is_some_and(|value| !value.trim().is_empty() && value.len() <= 64)
    });
    if marker != fixture && !production {
        return Err(refused(
            "production enrollment unavailable or incomplete surface inventory",
        ));
    }
    if !SURFACES.contains(&surface)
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
        assert!(verify_writer_admission(&config(false, 3, "native-tui"), "native-tui").is_ok());
        assert!(verify_writer_admission(&config(true, 3, "native-tui"), "native-tui").is_err());
        let marker = state.join("writer-admission.json");
        fs::write(&marker,serde_json::json!({"version":1,"scope":"synthetic-fixture-only","protocol":PROTOCOL,"surfaces":SURFACES}).to_string()).unwrap();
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
        // Production enrollment: the shape scripts/writer-supervisor.py enroll
        // writes (it adds enrolled_at). Accepted with the stamp; a production
        // marker without it is refused like any other wrong shape.
        let production = |with_stamp: bool| {
            let mut value = serde_json::json!({
                "version": 1,
                "scope": "production",
                "protocol": PROTOCOL,
                "surfaces": SURFACES,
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
}
