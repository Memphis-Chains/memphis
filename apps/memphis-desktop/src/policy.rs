//! Uprawnienia powierzchni desktop.
//!
//! Silnik czyta `MEMPHIS_OPERATOR_MAX_TOOL_TIER` przy każdej turze i przy
//! każdym wywołaniu narzędzia z UI. Aplikacja trzyma tę wartość w jednym
//! miejscu: `Policy` ustawia zmienną środowiskową i zapamiętuje wybór
//! operatora w `~/.local/share/memphis-desktop/policy-tier`, żeby po
//! restarcie obowiązywał ten sam poziom. Domyślnie 2 — pełny dostęp do
//! komputera, tak jak w TUI. Operator może zjechać do 1 albo 0.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU8, Ordering};

pub const ENV_KEY: &str = "MEMPHIS_OPERATOR_MAX_TOOL_TIER";
pub const MAX_ALLOWED: u8 = 2;

pub struct Policy(AtomicU8);

fn store_path() -> Option<PathBuf> {
    let base = std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share")))?;
    Some(base.join("memphis-desktop/policy-tier"))
}

fn persisted() -> Option<u8> {
    let raw = std::fs::read_to_string(store_path()?).ok()?;
    raw.trim().parse::<u8>().ok().filter(|tier| *tier <= MAX_ALLOWED)
}

impl Policy {
    pub fn load() -> Self {
        let tier = persisted().unwrap_or(MAX_ALLOWED);
        std::env::set_var(ENV_KEY, tier.to_string());
        Self(AtomicU8::new(tier))
    }

    #[cfg(test)]
    pub fn at(tier: u8) -> Self {
        Self(AtomicU8::new(tier))
    }

    pub fn max(&self) -> u8 {
        self.0.load(Ordering::Acquire)
    }

    pub fn set(&self, tier: u8) -> Result<u8, &'static str> {
        if tier > MAX_ALLOWED {
            return Err("Najwyższy poziom uprawnień to 2.");
        }
        self.0.store(tier, Ordering::Release);
        std::env::set_var(ENV_KEY, tier.to_string());
        if let Some(path) = store_path() {
            if let Some(dir) = path.parent() {
                let _ = std::fs::create_dir_all(dir);
            }
            let _ = std::fs::write(path, tier.to_string());
        }
        Ok(tier)
    }
}
