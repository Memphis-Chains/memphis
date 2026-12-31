// The renderer only sees these projections, never OperatorConfig, vault entries,
// tool results, file paths or raw provider errors.
use memphis_operator::{
    verify_writer_admission, ChatStreamEvent, MinimaxFlash, OperatorError, OperatorRuntime,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};

pub type Result<T> = std::result::Result<T, &'static str>;

#[derive(Clone, Serialize, PartialEq)]
pub struct Model {
    pub(crate) provider: String,
    pub(crate) model: Option<String>,
    levels: Vec<&'static str>,
    effort: Option<&'static str>,
}

impl Model {
    fn new(provider: &str, model: Option<&str>, effort: Option<&str>) -> Self {
        let flash = model
            .filter(|_| provider == "minimax")
            .and_then(MinimaxFlash::parse);
        Self {
            provider: provider.to_owned(),
            model: model.map(str::to_owned),
            levels: flash.map(|m| m.levels().to_vec()).unwrap_or_default(),
            effort: flash.map(|m| m.effort(effort)),
        }
    }
    pub fn from_parts(provider: &str, model: Option<&str>, effort: Option<&str>) -> Self {
        Self::new(provider, model, effort)
    }

    fn with_effort(&self, value: Option<&str>) -> Result<Option<(MinimaxFlash, &'static str)>> {
        let Some(level) = value else { return Ok(None) };
        let flash = self
            .model
            .as_deref()
            .filter(|_| self.provider == "minimax")
            .and_then(MinimaxFlash::parse)
            .ok_or("Ten model nie obsługuje poziomów rozumowania.")?;
        let level = flash
            .normalize_effort(level)
            .ok_or("Nieobsługiwany poziom rozumowania.")?;
        Ok(Some((flash, level)))
    }
}

fn base_models(engine: &OperatorRuntime) -> Vec<Model> {
    let conf = engine.config();
    let default = conf.default_provider.as_str();
    let effort = conf.env("MINIMAX_REASONING_EFFORT");
    let model = match default {
        "minimax" => Some(conf.env("MINIMAX_MODEL").unwrap_or(MinimaxFlash::M31.id())),
        "local-fallback" => Some("local-fallback-v0"),
        "ollama" => conf.env("OLLAMA_MODEL"),
        "deepseek" => conf.env("DEEPSEEK_MODEL"),
        "shared-llm" => conf.env("SHARED_LLM_MODEL"),
        _ => None,
    };
    let mut list = vec![Model::new(default, model, effort)];
    if default == "minimax" {
        for flash in [MinimaxFlash::M31, MinimaxFlash::DeepSeek] {
            if model.and_then(MinimaxFlash::parse) != Some(flash) {
                list.push(Model::new(default, Some(flash.id()), effort));
            }
        }
    }
    list
}

pub struct Desktop {
    pub runtime: OperatorRuntime,
    pub models: Mutex<Vec<Model>>,
    pub active: Mutex<Option<Arc<AtomicBool>>>,
}

impl Desktop {
    pub fn new(runtime: OperatorRuntime) -> Result<Self> {
        admitted(&runtime)?;
        Ok(Self {
            models: Mutex::new(base_models(&runtime)),
            runtime,
            active: Mutex::new(None),
        })
    }

    pub fn start(&self) -> Result<Arc<AtomicBool>> {
        let mut active = self
            .active
            .lock()
            .map_err(|_| "Uruchom aplikację ponownie.")?;
        if active.is_some() {
            return Err("Poczekaj na zakończenie odpowiedzi.");
        }
        let flag = Arc::new(AtomicBool::new(false));
        *active = Some(flag.clone());
        Ok(flag)
    }

    pub fn cancel(&self) -> bool {
        if let Ok(active) = self.active.lock() {
            if let Some(flag) = active.as_ref() {
                flag.store(true, Ordering::Release);
                return true;
            }
        }
        false
    }

    pub fn selected(&self, turn: &Turn) -> Result<Model> {
        self.models
            .lock()
            .map_err(|_| "Odśwież listę modeli.")?
            .iter()
            .find(|m| m.provider == turn.provider && m.model == turn.model)
            .cloned()
            .ok_or("Wybierz model z listy silnika.")
    }
}

pub fn admitted(runtime: &OperatorRuntime) -> Result<()> {
    let conf = runtime.config();
    if conf.env("MEMPHIS_CODE_CUTOVER_MODE").is_some() {
        return Err("Trwa migracja rozmów. Poczekaj na zakończenie migracji.");
    }
    // A desktop process cannot claim the terminal's writer lease.
    verify_writer_admission(conf, "native-desktop")
        .map_err(|_| "Blokada zapisu Memphis. Sprawdź stan migracji w terminalu.")
}

pub fn discover(runtime: &OperatorRuntime) -> Vec<Model> {
    let mut list = base_models(runtime);
    for status in runtime.provider_statuses() {
        if !status.configured || !status.available {
            continue;
        }
        for name in status.models.iter().take(100) {
            let item = Model::new(
                &status.name,
                Some(name),
                runtime.config().env("MINIMAX_REASONING_EFFORT"),
            );
            if !list.contains(&item) {
                list.push(item);
            }
        }
    }
    list
}

pub fn overview(runtime: &OperatorRuntime) -> Result<Value> {
    admitted(runtime)?;
    let snapshot = runtime.snapshot();
    let overview = snapshot.overview.ok_or("Brak danych silnika.")?;
    let sessions = snapshot.sessions.map(|s| s.sessions).unwrap_or_default();
    Ok(json!({
        "sessions": sessions, "database": snapshot.sessions_error.is_none(),
        "memory": snapshot.memory_error.is_none(),
        "provider": overview.default_provider, "chains": overview.chains, "blocks": overview.blocks,
        "entries": overview.exact_entries, "documents": overview.semantic_docs,
        "mode": overview.embed_mode, "models":base_models(runtime)
    }))
}

pub fn validate_session(id: &str) -> Result<()> {
    if id.is_empty()
        || id.len() > 200
        || id.trim() != id
        || id.chars().any(|c| c.is_control() || c == '/' || c == '\\')
    {
        return Err("Nieprawidłowy identyfikator rozmowy.");
    }
    Ok(())
}

/// Wyszukiwanie w pamięci. `mode = "semantic"` idzie przez indeks
/// embeddingów, domyślnie przez indeks dokładny. `chain` zawęża tryb
/// dokładny do jednego łańcucha.
pub fn search(
    runtime: &OperatorRuntime,
    text: &str,
    mode: Option<&str>,
    chain: Option<&str>,
) -> Result<Value> {
    let query = text.trim();
    if query.is_empty() || query.chars().count() > 256 {
        return Err("Wpisz od 1 do 256 znaków.");
    }
    if mode == Some("semantic") {
        let results = runtime
            .search_semantic(query, 20)
            .map_err(|_| "Wyszukiwanie semantyczne jest niedostępne.")?;
        let hits: Vec<_> = results
            .semantic_hits
            .into_iter()
            .map(|h| {
                json!({
                    "mode": "semantic", "id": h.id, "score": h.score,
                    "preview": h.preview, "tags": h.tags,
                })
            })
            .collect();
        return Ok(json!(hits));
    }
    let chain = chain.map(str::trim).filter(|value| !value.is_empty());
    let results = runtime
        .search_exact(query, 20, chain)
        .map_err(|_| "Indeks pamięci jest niedostępny.")?;
    let hits: Vec<_> = results
        .exact_hits
        .into_iter()
        .map(|h| {
            json!({
                "mode": "exact", "chain": h.chain, "index": h.block_index, "kind": h.block_type,
                "summary": h.summary, "snippet": h.snippet,
            })
        })
        .collect();
    Ok(json!(hits))
}

/// Stan dostawców modeli: konfiguracja, dostępność i listy modeli.
/// Odpowiedzi błędów są już przefiltrowane przez silnik — ramki
/// renderera nigdy nie widzą surowego payloadu dostawcy.
pub fn providers(runtime: &OperatorRuntime) -> Value {
    let list: Vec<Value> = runtime
        .provider_statuses()
        .into_iter()
        .map(|status| {
            json!({
                "name": status.name,
                "configured": status.configured,
                "available": status.available,
                "defaultModel": status.default_model,
                "models": status.models,
                "capabilities": status.model_capabilities.iter().map(|cap| json!({
                    "model": cap.model,
                    "contextWindowTokens": cap.context_window_tokens,
                    "supportsStreaming": cap.supports_streaming,
                    "supportsVision": cap.supports_vision,
                })).collect::<Vec<_>>(),
                "error": status.error,
            })
        })
        .collect();
    json!({ "default": runtime.config().default_provider, "providers": list })
}

/// Migawka stanu: system (kanały, gotowość), pamięć, vault (tylko
/// metadane) i przypadki. Jedno wywołanie na widok „Stan”.
pub fn system(runtime: &OperatorRuntime) -> Result<Value> {
    admitted(runtime)?;
    let snapshot = runtime.snapshot();
    Ok(json!({
        "system": snapshot.system,
        "memory": snapshot.memory,
        "vault": snapshot.vault,
        "cases": snapshot.cases,
        "overview": snapshot.overview,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Turn {
    session: String,
    prompt: String,
    provider: String,
    model: Option<String>,
    effort: Option<String>,
}

impl Turn {
    pub fn assignment(
        session: String,
        prompt: String,
        provider: String,
        model: Option<String>,
        effort: Option<String>,
    ) -> Self {
        Self {
            session,
            prompt,
            provider,
            model,
            effort,
        }
    }
}

fn turn_error(error: OperatorError) -> &'static str {
    if error.to_string().contains("does not support tools") {
        return "Ten model nie obsługuje narzędzi. Wybierz inny model rozmowy.";
    }
    match error {
        OperatorError::Cancelled => "Zatrzymano generowanie.",
        OperatorError::ContextOverflow { .. } => {
            "Przekroczono limit kontekstu. Zacznij nową rozmowę."
        }
        OperatorError::ToolOutcomeUnknown(_) => {
            "Nieznany wynik narzędzia. Sprawdź memphis recovery list przed ponowieniem."
        }
        OperatorError::Sqlite(_) => "Baza jest niedostępna. Sprawdź stan silnika.",
        OperatorError::Vault(_) | OperatorError::VaultState(_) | OperatorError::VaultEntry(_) => {
            "Nie można odczytać klucza dostawcy z vaulta. Sprawdź stan vaulta w terminalu."
        }
        OperatorError::ProviderStreamTimeout => {
            "Dostawca nie odpowiedział na czas. Spróbuj ponownie."
        }
        OperatorError::ProviderHttp { status, .. } if status == 401 || status == 403 => {
            "Dostawca odrzucił klucz (HTTP 401/403). Sprawdź konfigurację dostawcy w terminalu."
        }
        OperatorError::ProviderHttp { status, .. } if status == 429 => {
            "Dostawca ogranicza tempo (HTTP 429). Poczekaj chwilę i spróbuj ponownie."
        }
        OperatorError::ProviderHttp { .. } | OperatorError::ProviderTransport { .. } => {
            "Brak połączenia z dostawcą. Sprawdź sieć i wybrany model."
        }
        OperatorError::Message(text) if text.contains("recovery") => {
            "Rozmowa wymaga sprawdzenia. Użyj memphis recovery list w terminalu."
        }
        _ => "Silnik nie ukończył odpowiedzi. Sprawdź model i połączenie z dostawcą.",
    }
}

// The GUI receives a turn-local sequence number. Provider IDs, arguments
// and tool output stay in the operator, including on failure.
#[derive(Default)]
struct Activity {
    serial: usize,
    pending: Option<String>,
}

impl Activity {
    fn project(&mut self, event: ChatStreamEvent) -> Option<Value> {
        Some(match event {
            ChatStreamEvent::ModelStarted => json!({"phase":"waiting"}),
            ChatStreamEvent::Thinking => json!({"phase":"thinking"}),
            ChatStreamEvent::Text(text) => json!({"text": text}),
            ChatStreamEvent::Truncated { .. } => json!({"phase":"partial"}),
            ChatStreamEvent::ToolStarted { id, name, detail } => {
                self.serial += 1;
                self.pending = Some(id);
                let known = memphis_operator::native_tool_catalog()
                    .iter()
                    .any(|t| t.name == name);
                let tool = if known { name.as_str() } else { "narzędzie" };
                json!({"phase":"start","tool":tool,"call":self.serial,"detail":detail})
            }
            ChatStreamEvent::Tool {
                id,
                failed,
                elapsed_ms,
                ..
            } => {
                if self.pending.as_ref() != Some(&id) {
                    return None;
                }
                self.pending = None;
                json!({"phase":"end","call":self.serial,"failed":failed,"ms":elapsed_ms})
            }
            ChatStreamEvent::Usage(_) | ChatStreamEvent::StreamStats(_) => return None,
        })
    }
}

pub fn generate(
    mut runtime: OperatorRuntime,
    turn: Turn,
    choice: Model,
    flag: &AtomicBool,
    mut stream: impl FnMut(Value),
) -> Result<Value> {
    admitted(&runtime)?;
    validate_session(&turn.session)?;
    if turn.prompt.trim().is_empty() || turn.prompt.chars().count() > 32000 {
        return Err("Wiadomość musi zawierać od 1 do 32 000 znaków.");
    }
    if let Some((flash, level)) = choice.with_effort(turn.effort.as_deref())? {
        runtime.set_minimax_reasoning_effort(flash, level);
    }
    if flag.load(Ordering::Acquire) {
        return Err("Zatrzymano generowanie.");
    }
    let mut activity = Activity::default();
    let result = runtime
        .chat_stream_with_cancel(
            Some(&turn.session),
            &turn.prompt,
            Some(&choice.provider),
            choice.model.as_deref(),
            Some(flag),
            |event| {
                if let Some(update) = activity.project(event) {
                    stream(update);
                }
            },
        )
        .map_err(turn_error)?;
    Ok(
        json!({"text":result.reply,"session":result.session_id,"model":result.model,"provider":result.provider,
        "tokens":result.token_usage.as_ref().map(|u|u.total_tokens), "usage":result.token_usage,
        "estimate":result.prompt_estimate, "contextWindow":result.effective_context_window,
        "degraded":result.degraded}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn activity_only_exposes_matched_outcomes_and_public_metadata() {
        let mut a = Activity::default();
        assert_eq!(
            a.project(ChatStreamEvent::Thinking),
            Some(json!({"phase":"thinking"}))
        );
        let start = a
            .project(ChatStreamEvent::ToolStarted {
                id: "private-id".into(),
                name: "private-name".into(),
                detail: String::new(),
            })
            .unwrap();
        assert_eq!(
            start,
            json!({"phase":"start","call":1,"tool":"narzędzie","detail":""})
        );
        let end = |id: &str| ChatStreamEvent::Tool {
            id: id.into(),
            name: "secret".into(),
            display: "private-output".into(),
            failed: true,
            elapsed_ms: 42,
        };
        assert_eq!(a.project(end("different")), None);
        assert_eq!(
            a.project(end("private-id")),
            Some(json!({"phase":"end","call":1,"failed":true,"ms":42}))
        );
        assert_eq!(a.project(end("private-id")), None);
    }
    #[test]
    fn deepseek_and_m31_use_the_operators_distinct_effort_contracts() {
        let deep = Model::new("minimax", Some("DeepSeek-V4.1"), None);
        assert_eq!(deep.levels, MinimaxFlash::DeepSeek.levels());
        assert_eq!(deep.effort, Some("high"));
        assert_eq!(
            deep.with_effort(Some("none")).unwrap(),
            Some((MinimaxFlash::DeepSeek, "none"))
        );
        assert!(deep.with_effort(Some("invalid")).is_err());
        let m31 = Model::new("minimax", Some(MinimaxFlash::M31.id()), None);
        assert!(m31.with_effort(Some("none")).is_err());
        assert!(Model::new("ollama", Some("DeepSeek-Flash"), None)
            .with_effort(Some("high"))
            .is_err());
    }
    #[test]
    fn session_ids_do_not_alias_other_sessions() {
        for id in ["tui-abc", "desktop-123", "agent:operator:local"] {
            assert!(validate_session(id).is_ok())
        }
        for id in ["", " default", "two\nparts", "../private", &"a".repeat(201)] {
            assert!(validate_session(id).is_err())
        }
    }
    #[test]
    fn vault_and_provider_errors_get_their_own_operator_facing_message() {
        let vault = turn_error(OperatorError::Vault(
            "VAULT_PEPPER_REQUIRED: internal".into(),
        ));
        assert!(vault.contains("vault"), "{vault}");
        assert!(
            !vault.contains("VAULT_PEPPER_REQUIRED"),
            "internals must not leak"
        );
        let unauthorized = turn_error(OperatorError::ProviderHttp {
            status: 401,
            message: "private payload".into(),
        });
        assert!(unauthorized.contains("401"), "{unauthorized}");
        assert!(!unauthorized.contains("private payload"));
        let transport = turn_error(OperatorError::ProviderTransport {
            transient: true,
            message: "private payload".into(),
        });
        assert!(transport.contains("połączenia"), "{transport}");
        assert!(!transport.contains("private payload"));
    }

    #[test]
    fn transport_errors_cannot_expose_provider_payloads() {
        let message = turn_error(OperatorError::ProviderTransport {
            transient: false,
            message: "private payload".into(),
        });
        assert!(!message.contains("private payload"));
    }
    #[test]
    fn renderer_cannot_supply_additional_permissions_or_tool_definitions() {
        let turn = json!({"session":"desktop-x","prompt":"test","provider":"ollama","tools":["exec"],"tier":3});
        assert!(serde_json::from_value::<Turn>(turn).is_err());
    }
    #[test]
    fn single_active_turn_and_cancellation() {
        let runtime = OperatorRuntime::from_env();
        let desktop = Desktop {
            models: Mutex::new(vec![Model::new("local-fallback", None, None)]),
            runtime,
            active: Mutex::new(None),
        };
        let turn = Turn {
            session: "desktop-123".into(),
            prompt: "test".into(),
            provider: "unknown".into(),
            model: None,
            effort: None,
        };
        assert!(desktop.selected(&turn).is_err());
        assert!(!desktop.cancel());
        let flag = desktop.start().unwrap();
        assert!(desktop.start().is_err());
        assert!(desktop.cancel());
        assert!(flag.load(Ordering::Acquire));
    }
}
