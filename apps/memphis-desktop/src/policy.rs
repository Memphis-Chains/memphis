//! Uprawnienia powierzchni desktop.
//!
//! Silnik czyta `MEMPHIS_OPERATOR_MAX_TOOL_TIER` przy każdej turze i przy
//! każdym wywołaniu narzędzia z UI. Aplikacja trzyma tę wartość w jednym
//! miejscu: `Policy` ustawia zmienną środowiskową i zapamiętuje wybór
//! operatora w `~/.local/share/memphis-desktop/policy-tier`, żeby po
//! restarcie obowiązywał ten sam poziom. Domyślnie 2 — pełny dostęp do
//! komputera, tak jak w TUI. Operator może zjechać do 1 albo 0.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub const ENV_KEY: &str = "MEMPHIS_OPERATOR_MAX_TOOL_TIER";
pub const MAX_ALLOWED: u8 = 2;

pub struct Policy(Mutex<QueuedRequest>, AtomicBool);

// Requests share a revocation flag, but each retains its original ceiling.
// A decrease retires the flag even if the ceiling is raised again later.
#[derive(Clone)]
pub struct QueuedRequest {
    tier: u8,
    revoked: Arc<AtomicBool>,
}

pub fn directory() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share"))
        })?;
    base.is_absolute().then(|| base.join("memphis-desktop"))
}

// Only a genuinely new profile uses the original desktop default.
fn persisted(path: &std::path::Path) -> std::io::Result<u8> {
    use std::io::{Error, ErrorKind};
    match std::fs::symlink_metadata(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(MAX_ALLOWED),
        Ok(m) if m.is_file() && m.len() <= 16 => {}
        _ => return Err(Error::from(ErrorKind::InvalidData)),
    }
    let text = std::fs::read_to_string(path)?;
    match text.trim() {
        "0" => Ok(0),
        "1" => Ok(1),
        "2" => Ok(2),
        _ => Err(Error::from(ErrorKind::InvalidData)),
    }
}

fn save_tier(path: &std::path::Path, tier: u8) -> std::io::Result<()> {
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    use std::time::{SystemTime, UNIX_EPOCH};

    let dir = path.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "path has no parent")
    })?;
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("policy-tier");
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let tmp = dir.join(format!(".{}.{}.{}.tmp", name, std::process::id(), stamp));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let write_result = file
        .write_all(tier.to_string().as_bytes())
        .and_then(|_| file.sync_all());
    if let Err(error) = write_result {
        drop(file);
        let _ = fs::remove_file(&tmp);
        return Err(error);
    }
    drop(file);
    if let Err(error) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(error);
    }
    std::fs::File::open(dir)?.sync_all()
}

impl Policy {
    pub fn load() -> Self {
        let value = directory().and_then(|d| persisted(&d.join("policy-tier")).ok());
        let policy = Self::at(value.unwrap_or(0));
        policy.1.store(value.is_none(), Ordering::Release);
        std::env::set_var(ENV_KEY, policy.max().to_string());
        policy
    }

    pub fn warning(&self) -> bool {
        self.1.load(Ordering::Acquire)
    }

    pub fn at(tier: u8) -> Self {
        Self(
            Mutex::new(QueuedRequest {
                tier,
                revoked: Arc::new(AtomicBool::new(false)),
            }),
            AtomicBool::new(false),
        )
    }

    pub fn max(&self) -> u8 {
        self.0.lock().map(|current| current.tier).unwrap_or(0)
    }

    pub fn request(&self) -> Result<QueuedRequest, &'static str> {
        self.0
            .lock()
            .map(|current| current.clone())
            .map_err(|_| "Brak dostępu do uprawnień.")
    }

    fn update(
        &self,
        tier: u8,
        save: impl FnOnce(u8) -> std::io::Result<()>,
        apply: impl FnOnce(u8),
    ) -> Result<u8, &'static str> {
        if tier > MAX_ALLOWED {
            return Err("Najwyższy poziom uprawnień to 2.");
        }
        let mut current = self.0.lock().map_err(|_| "Brak dostępu do uprawnień.")?;
        let saved = save(tier).is_ok();
        self.1.store(!saved, Ordering::Release);
        if !saved && tier >= current.tier {
            return Err("Nie zapisano uprawnień. Sprawdź dostęp do katalogu ustawień.");
        }
        if tier < current.tier {
            current.revoked.store(true, Ordering::Release);
            current.revoked = Arc::new(AtomicBool::new(false));
        }
        current.tier = tier;
        // Keep the environment and preference writes in the same order as the changes.
        apply(tier);
        if !saved {
            return Err(
                "Obniżono poziom tylko w tym oknie. Nie udało się zapisać ustawienia na dysku.",
            );
        }
        Ok(tier)
    }

    #[cfg(test)]
    fn store_tier(&self, tier: u8) -> Result<u8, &'static str> {
        self.update(tier, |_| Ok(()), |_| {})
    }

    pub fn set(&self, tier: u8) -> Result<u8, &'static str> {
        use std::os::unix::fs::DirBuilderExt;
        self.update(
            tier,
            |value| {
                let dir = directory().ok_or(std::io::ErrorKind::NotFound)?;
                std::fs::DirBuilder::new()
                    .recursive(true)
                    .mode(0o700)
                    .create(&dir)?;
                save_tier(&dir.join("policy-tier"), value)
            },
            |v| std::env::set_var(ENV_KEY, v.to_string()),
        )
    }
}

impl QueuedRequest {
    // This is the dispatch boundary. We never hold the policy lock during a tool.
    pub fn dispatch<T>(self, run: impl FnOnce(u8) -> T) -> Result<T, &'static str> {
        if self.revoked.load(Ordering::Acquire) {
            return Err("Cofnięto zgodę na narzędzie.");
        }
        Ok(run(self.tier))
    }

    pub fn dispatch_file_read<T>(
        self,
        read: impl FnOnce() -> Result<T, &'static str>,
    ) -> Result<T, &'static str> {
        self.dispatch(|tier| {
            if tier < 2 {
                return Err("Odczyt plików wymaga poziomu uprawnień 2.");
            }
            read()
        })?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lower_after_queue_invalidates() {
        let policy = Policy::at(2);
        let queued = policy.request().unwrap();
        policy.store_tier(0).unwrap();
        assert!(queued
            .dispatch::<()>(|_| panic!("revoked call started"))
            .is_err());
        assert_eq!(policy.request().unwrap().dispatch(|tier| tier), Ok(0));
    }

    #[test]
    fn lower_then_raise_keeps_queued_invalid() {
        let policy = Policy::at(2);
        let queued = policy.request().unwrap();
        policy.store_tier(0).unwrap();
        policy.store_tier(2).unwrap();
        assert!(queued
            .dispatch::<()>(|_| panic!("revoked call restarted"))
            .is_err());
        assert_eq!(policy.request().unwrap().dispatch(|tier| tier), Ok(2));
    }

    #[test]
    fn raise_does_not_expand_queued_tier() {
        let policy = Policy::at(0);
        let queued = policy.request().unwrap();
        policy.store_tier(2).unwrap();
        assert_eq!(queued.dispatch(|tier| tier), Ok(0));
    }

    #[test]
    fn directory_read_needs_original_and_current_permission() {
        let policy = Policy::at(2);
        let stale = policy.request().unwrap();
        policy.store_tier(1).unwrap();
        let restricted = policy.request().unwrap();
        policy.store_tier(2).unwrap();
        for request in [stale, restricted] {
            assert!(request
                .dispatch_file_read::<()>(|| panic!("unauthorized directory read"))
                .is_err());
        }
        let fresh = policy.request().unwrap();
        assert_eq!(fresh.dispatch_file_read(|| Ok(42)), Ok(42));
    }

    #[test]
    fn queued_worker_observes_revocation_without_interrupting_active_work() {
        let policy = Policy::at(2);
        let other = Policy::at(2);
        let queued = policy.request().unwrap();
        let unaffected = other.request().unwrap();
        let (send, receive) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            receive.recv().unwrap();
            queued.dispatch::<()>(|_| panic!("stale worker started"))
        });
        let active = policy.request().unwrap().dispatch(|tier| {
            policy.store_tier(0).unwrap();
            send.send(()).unwrap();
            tier
        });
        assert_eq!(active, Ok(2));
        assert!(worker.join().unwrap().is_err());
        assert_eq!(unaffected.dispatch(|tier| tier), Ok(2));
    }

    #[test]
    fn unavailable_storage_never_grants_but_still_revokes() {
        let p = Policy::at(2);
        let queued = p.request().unwrap();
        let full = |_| Err(std::io::Error::from_raw_os_error(28));
        assert!(p.update(0, full, |_| {}).is_err());
        assert_eq!(p.max(), 0);
        assert!(p.warning());
        assert!(queued.dispatch(|_| panic!("revoked")).is_err());
        assert!(p.update(2, full, |_| panic!("granted")).is_err());
        assert_eq!(p.max(), 0);
        p.store_tier(1).unwrap();
        assert!(!p.warning());
    }

    #[test]
    fn preference_survives_reload_and_rejects_bad_files() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("tier-{}", std::process::id()));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("policy-tier");
        assert_eq!(persisted(&path).unwrap(), 2);
        for tier in [1, 2, 0] {
            save_tier(&path, tier).unwrap();
            assert_eq!(persisted(&path).unwrap(), tier);
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        for bad in ["", "3", "invalid"] {
            std::fs::write(&path, bad).unwrap();
            assert!(persisted(&path).is_err());
        }
        assert!(persisted(&dir).is_err());
        assert!(save_tier(&dir, 0).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
