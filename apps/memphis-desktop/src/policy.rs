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

pub struct Policy(Mutex<QueuedRequest>);

// Requests share a revocation flag, but each retains its original ceiling.
// A decrease retires the flag even if the ceiling is raised again later.
#[derive(Clone)]
pub struct QueuedRequest {
    tier: u8,
    revoked: Arc<AtomicBool>,
}

fn store_path() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share"))
        })?;
    Some(base.join("memphis-desktop/policy-tier"))
}

fn persisted() -> Option<u8> {
    let raw = std::fs::read_to_string(store_path()?).ok()?;
    raw.trim()
        .parse::<u8>()
        .ok()
        .filter(|tier| *tier <= MAX_ALLOWED)
}

impl Policy {
    pub fn load() -> Self {
        let tier = persisted().unwrap_or(MAX_ALLOWED);
        std::env::set_var(ENV_KEY, tier.to_string());
        Self::at(tier)
    }

    pub fn at(tier: u8) -> Self {
        Self(Mutex::new(QueuedRequest {
            tier,
            revoked: Arc::new(AtomicBool::new(false)),
        }))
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

    fn update(&self, tier: u8, save: impl FnOnce(u8)) -> Result<u8, &'static str> {
        if tier > MAX_ALLOWED {
            return Err("Najwyższy poziom uprawnień to 2.");
        }
        let mut current = self.0.lock().map_err(|_| "Brak dostępu do uprawnień.")?;
        if tier < current.tier {
            current.revoked.store(true, Ordering::Release);
            current.revoked = Arc::new(AtomicBool::new(false));
        }
        current.tier = tier;
        // Keep the environment and preference writes in the same order as the changes.
        save(tier);
        Ok(tier)
    }

    #[cfg(test)]
    fn store_tier(&self, tier: u8) -> Result<u8, &'static str> {
        self.update(tier, |_| {})
    }

    pub fn set(&self, tier: u8) -> Result<u8, &'static str> {
        self.update(tier, |tier| {
            std::env::set_var(ENV_KEY, tier.to_string());
            if let Some(path) = store_path() {
                if let Some(dir) = path.parent() {
                    let _ = std::fs::create_dir_all(dir);
                }
                let _ = std::fs::write(path, tier.to_string());
            }
        })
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
}
