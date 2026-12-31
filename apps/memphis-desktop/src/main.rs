#[path = "../../../crates/memphis-tui/src/backup_evidence.rs"]
mod backup_evidence;
#[cfg(target_os = "linux")]
mod blood;
mod conversations;
mod engine;
mod management;
mod media;
mod mission;
mod policy;
mod recovery;
mod workspace;
use engine::{Desktop, Model, Result, Turn};
use memphis_operator::OperatorRuntime;
use policy::Policy;
use serde_json::{json, Value};
use std::process::ExitCode;
use tauri::{ipc::Channel, Emitter, Manager, State};

async fn work<T: Send + 'static>(task: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| "Przerwane zadanie silnika.")?
}

#[tauri::command]
async fn overview(state: State<'_, Desktop>, app: tauri::AppHandle) -> Result<Value> {
    let runtime = state.runtime.clone();
    let mut snapshot = work(move || engine::overview(&runtime)).await?;
    snapshot["version"] = json!(app.package_info().version.to_string());
    snapshot["models"] = json!(*state.models.lock().map_err(|_| "Odśwież listę modeli.")?);
    Ok(snapshot)
}

#[tauri::command]
async fn models(state: State<'_, Desktop>) -> Result<Vec<Model>> {
    let runtime = state.runtime.clone();
    let list = work(move || Ok(engine::discover(&runtime))).await?;
    *state.models.lock().map_err(|_| "Odśwież listę modeli.")? = list.clone();
    Ok(list)
}

#[tauri::command]
async fn history(
    state: State<'_, Desktop>,
    session: String,
    before: Option<String>,
) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || {
        engine::admitted(&runtime)?;
        engine::validate_session(&session)?;
        let before = before
            .map(|id| id.parse::<i64>())
            .transpose()
            .map_err(|_| "Nieprawidłowa pozycja w historii.")?;
        conversations::history(&runtime.config().database_path, &session, before)
            .map_err(|_| "Nie można wczytać rozmowy.")
    })
    .await
}

#[tauri::command]
async fn sessions(
    state: State<'_, Desktop>,
    query: String,
    aliases: Vec<String>,
    after: Option<[String; 2]>,
) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || {
        engine::admitted(&runtime)?;
        conversations::sessions(&runtime.config().database_path, &query, &aliases, after)
            .map_err(|_| "Nie można odczytać listy rozmów.")
    })
    .await
}

#[tauri::command]
async fn search(
    state: State<'_, Desktop>,
    text: String,
    mode: Option<String>,
    chain: Option<String>,
) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || engine::search(&runtime, &text, mode.as_deref(), chain.as_deref())).await
}

#[tauri::command]
async fn providers(state: State<'_, Desktop>) -> std::result::Result<Value, String> {
    let runtime = state.runtime.clone();
    Ok(work(move || Ok(engine::providers(&runtime)))
        .await
        .unwrap_or_else(|message| json!({ "default": "", "providers": [], "error": message })))
}

#[tauri::command]
async fn system(state: State<'_, Desktop>) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || engine::system(&runtime)).await
}

#[tauri::command]
fn requests(state: State<'_, Desktop>) -> Value {
    json!(memphis_operator::pending_evolve_requests(
        state.runtime.config()
    ))
}

#[tauri::command]
async fn chat(state: State<'_, Desktop>, turn: Turn, updates: Channel<Value>) -> Result<Value> {
    let runtime = state.runtime.clone();
    let model = state.selected(&turn)?;
    let flag = state.start()?;
    let result = work(move || {
        engine::generate(runtime, turn, model, &flag, |event| {
            if updates.send(event).is_err() {
                flag.store(true, std::sync::atomic::Ordering::Release);
            }
        })
    })
    .await;
    *state
        .active
        .lock()
        .map_err(|_| "Uruchom aplikację ponownie.")? = None;
    result
}

#[tauri::command]
fn stop(state: State<'_, Desktop>) -> bool {
    state.cancel()
}

#[tauri::command]
fn tools() -> Value {
    json!(memphis_operator::native_tool_catalog())
}

#[tauri::command]
fn feature_catalog() -> Result<Value> {
    workspace::catalog()
}

#[tauri::command]
async fn management(state: State<'_, Desktop>, area: management::Area) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || management::read(&runtime, area)).await
}

#[tauri::command]
async fn operations(state: State<'_, Desktop>) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || workspace::operations(&runtime)).await
}

#[tauri::command]
async fn recovery(state: State<'_, Desktop>) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || {
        engine::admitted(&runtime)?;
        recovery::summary(&runtime.config().database_path)
            .map_err(|_| "Nie można odczytać stanu operacji. Sprawdź memphis recovery list.")
    })
    .await
}

#[tauri::command]
fn permissions(state: State<'_, Policy>) -> Value {
    json!({ "tier": state.max(), "ceiling": policy::MAX_ALLOWED,"warning":state.warning() })
}

#[tauri::command]
fn set_permissions(
    state: State<'_, Policy>,
    desktop: State<'_, Desktop>,
    tier: u8,
) -> std::result::Result<Value, String> {
    let active = desktop
        .active
        .lock()
        .map_err(|_| "Sprawdź stan aplikacji.")?;
    if active.is_some() {
        return Err("Poczekaj na zakończenie odpowiedzi.".to_string());
    }
    let tier = state.set(tier).map_err(str::to_string)?;
    Ok(json!({ "tier": tier, "ceiling": policy::MAX_ALLOWED,"warning":state.warning() }))
}

#[tauri::command]
async fn run_tool(
    state: State<'_, Desktop>,
    policy: State<'_, Policy>,
    name: String,
    args: Option<Value>,
) -> std::result::Result<Value, String> {
    let busy = state
        .active
        .lock()
        .map(|active| active.is_some())
        .unwrap_or(false);
    if busy {
        return Ok(json!({ "ok": false, "error": "Poczekaj na zakończenie odpowiedzi." }));
    }
    let request = policy.request().map_err(str::to_string)?;
    let runtime = state.runtime.clone();
    let arguments = args.unwrap_or_else(|| json!({}));
    let outcome = work(move || {
        engine::admitted(&runtime)?;
        let result = request
            .dispatch(|tier| memphis_operator::run_native_tool(&runtime, &name, arguments, tier))?;
        Ok(match result {
            Ok(payload) => json!({ "ok": true, "output": payload }),
            Err(error) => json!({ "ok": false, "error": error.to_string() }),
        })
    })
    .await;
    Ok(outcome.unwrap_or_else(|message| json!({ "ok": false, "error": message })))
}

#[tauri::command]
async fn list_dir(policy: State<'_, Policy>, path: String) -> Result<Value> {
    let request = policy.request()?;
    work(move || request.dispatch_file_read(|| media::listing(&path))).await
}

#[tauri::command]
async fn desk(state: State<'_, Desktop>) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || {
        engine::admitted(&runtime)?;
        mission::Desk::open(&runtime.config().database_path)?.load()
    })
    .await
}

#[tauri::command]
async fn skill_lab(
    state: State<'_, Desktop>,
    policy: State<'_, Policy>,
    revision: i64,
    change: Option<mission::skills::Change>,
) -> Result<Value> {
    let runtime = state.runtime.clone();
    let permission = policy.request()?;
    work(move || {
        engine::admitted(&runtime)?;
        let config = runtime.config();
        let mut desk = mission::Desk::open(&config.database_path)?;
        let evidence = management::document(
            &config
                .data_dir
                .join("config/scheduler/runtime-watch-state.json"),
        );
        desk.skills(revision, change, evidence, permission)
    })
    .await
}

#[tauri::command]
async fn desk_note(
    state: State<'_, Desktop>,
    session: String,
    revision: i64,
    title: String,
    draft: String,
) -> Result<i64> {
    let runtime = state.runtime.clone();
    work(move || {
        engine::admitted(&runtime)?;
        mission::Desk::open(&runtime.config().database_path)?
            .note(&session, revision, &title, &draft)
    })
    .await
}

#[tauri::command]
async fn desk_edit(
    state: State<'_, Desktop>,
    revision: i64,
    change: mission::Change,
) -> Result<Value> {
    if state
        .active
        .lock()
        .map_err(|_| "Brak dostępu do stanu okna.")?
        .is_some()
    {
        return Err("Poczekaj na zakończenie odpowiedzi.");
    }
    let runtime = state.runtime.clone();
    work(move || {
        engine::admitted(&runtime)?;
        mission::Desk::open(&runtime.config().database_path)?.change(revision, change)
    })
    .await
}

// The renderer cannot substitute a prompt during dispatch. The task is claimed
// transactionally and the regular operator handles the model, tools and stop.
#[tauri::command]
async fn desk_run(
    state: State<'_, Desktop>,
    policy: State<'_, Policy>,
    tier: u8,
    revision: i64,
    id: String,
    updates: Channel<Value>,
) -> Result<()> {
    let runtime = state.runtime.clone();
    let flag = state.start()?;
    let result = async {
        if policy.max() != tier {
            return Err("Poziom uprawnień zmienił się. Sprawdź zadanie ponownie.");
        }
        let path = runtime.config().database_path.clone();
        let key = id.clone();
        let source = runtime.clone();
        let turn = work(move || {
            engine::admitted(&source)?;
            mission::Desk::open(&path)?.start(revision, &key)
        })
        .await?;
        let model = state.selected(&turn);
        work(move || {
            let outcome = model.and_then(|m| {
                engine::generate(runtime.clone(), turn, m, &flag, |event| {
                    if updates.send(event).is_err() {
                        flag.store(true, std::sync::atomic::Ordering::Release);
                    }
                })
            });
            engine::admitted(&runtime)?;
            let delivered = if flag.load(std::sync::atomic::Ordering::Acquire) {
                None
            } else {
                outcome.as_ref().ok()
            };
            mission::Desk::open(&runtime.config().database_path)?.finish(&id, delivered)?;
            outcome.map(|_| ())
        })
        .await
    }
    .await;
    *state
        .active
        .lock()
        .map_err(|_| "Uruchom aplikację ponownie.")? = None;
    result
}

#[tauri::command]
async fn review_details(state: State<'_, Desktop>, id: String) -> Result<Value> {
    let runtime = state.runtime.clone();
    work(move || {
        engine::admitted(&runtime)?;
        recovery::details(&runtime.config().database_path, &id)
    })
    .await
}

#[tauri::command]
async fn review_terminal(
    state: State<'_, Desktop>,
    policy: State<'_, Policy>,
    id: String,
    preview: Value,
) -> Result<()> {
    if state
        .active
        .lock()
        .map_err(|_| "Brak dostępu do stanu okna.")?
        .is_some()
    {
        return Err("Zaczekaj na zakończenie tury.");
    }
    let runtime = state.runtime.clone();
    let request = policy.request()?;
    work(move || {
        engine::admitted(&runtime)?;
        let current = recovery::details(&runtime.config().database_path, &id)?;
        if current != preview {
            return Err("Stan tury zmienił się. Sprawdź ją ponownie.");
        }
        request.dispatch(|tier| {
            if tier < 2 {
                return Err("Potwierdzenie w terminalu wymaga Tier 2.");
            }
            recovery::terminal(&runtime, &id)
        })?
    })
    .await
}

#[tauri::command]
fn close_ready(window: tauri::Window, state: State<'_, Desktop>) -> Result<()> {
    if state
        .active
        .lock()
        .map_err(|_| "Sprawdź stan okna.")?
        .is_some()
    {
        return Err("Zatrzymaj odpowiedź przed zamknięciem okna.");
    }
    window.destroy().map_err(|_| "Nie udało się zamknąć okna.")
}

struct FlushOnClose(std::sync::atomic::AtomicBool);

#[tauri::command]
fn listen_close(ready: State<'_, FlushOnClose>) {
    ready.0.store(true, std::sync::atomic::Ordering::Release);
}

fn run() -> Result<()> {
    let context = tauri::generate_context!();
    let version = context.package_info().version.to_string();
    let mut args = std::env::args().skip(1);
    let flag = args.next();
    if args.next().is_some() {
        return Err("Nieobsługiwane argumenty.");
    }
    if flag.as_deref() == Some("--version") {
        println!("Memphis Desktop {version}");
        return Ok(());
    }

    // Only the native operator needs the resolved credentials. Drop them from the
    // environment before initializing any threads or starting WebKit helpers.
    // The operator's tool ceiling lives in Policy (default tier 2, changeable in
    // the window and persisted under ~/.local/share/memphis-desktop).
    let policy = Policy::load();
    let runtime = OperatorRuntime::from_env();
    for key in runtime.config().raw_env.keys() {
        let field = key.to_ascii_uppercase();
        if field == policy::ENV_KEY {
            continue;
        }
        if matches!(
            field.rsplit('_').next(),
            Some(
                "TOKEN"
                    | "SECRET"
                    | "PASSWORD"
                    | "PASSPHRASE"
                    | "PEPPER"
                    | "APIKEY"
                    | "PAT"
                    | "KEY"
            )
        ) {
            std::env::remove_var(key);
        }
    }
    let desktop = Desktop::new(runtime)?;
    match flag.as_deref() {
        #[cfg(target_os = "linux")]
        Some("--blood") => return blood::run(&desktop, &policy, &version),
        Some("--check-only") => {
            let stats = engine::overview(&desktop.runtime)?;
            let ok = stats["database"] == true;
            println!(
                "{}",
                json!({"version":version,"ok":ok,"engine":"memphis-operator","memory":stats["memory"]})
            );
            return if ok {
                Ok(())
            } else {
                Err("Nie udało się otworzyć bazy rozmów.")
            };
        }
        Some("--check-chat") => {
            let defaults = engine::overview(&desktop.runtime).map(|v| v["models"].clone());
            let first = defaults
                .ok()
                .and_then(|models| models.as_array().and_then(|list| list.first().cloned()));
            let Some(model) = first else {
                return Err("Brak modeli do sprawdzenia.");
            };
            let turn: Turn = serde_json::from_value(json!({
                "session": "desktop-check-chat",
                "prompt": "Odpowiedz jednym słowem: gotowe",
                "provider": model["provider"],
                "model": model["model"],
                "effort": model["effort"],
            }))
            .map_err(|_| "Nie można zbudować tury sprawdzającej.")?;
            let provider = model["provider"].as_str().unwrap_or_default().to_string();
            let selected = engine::Model::from_parts(
                &provider,
                model["model"].as_str(),
                model["effort"].as_str(),
            );
            let flag = std::sync::atomic::AtomicBool::new(false);
            let result = engine::generate(desktop.runtime.clone(), turn, selected, &flag, |_| {});
            match result {
                Ok(reply) => {
                    println!(
                        "{}",
                        json!({
                            "ok": true,
                            "provider": reply["provider"],
                            "model": reply["model"],
                            "reply": reply["text"],
                        })
                    );
                    return Ok(());
                }
                Err(message) => {
                    println!(
                        "{}",
                        json!({ "ok": false, "provider": provider, "error": message })
                    );
                    return Err(message);
                }
            }
        }
        Some("--check-api") => {
            let providers = engine::providers(&desktop.runtime);
            let system = engine::system(&desktop.runtime);
            let requests = memphis_operator::pending_evolve_requests(desktop.runtime.config());
            let exact = engine::search(&desktop.runtime, "test", None, None);
            let semantic = engine::search(&desktop.runtime, "test", Some("semantic"), None);
            let provider_count = providers["providers"]
                .as_array()
                .map(|l| l.len())
                .unwrap_or(0);
            let ok = provider_count > 0 && system.is_ok() && exact.is_ok();
            println!(
                "{}",
                json!({
                    "ok": ok,
                    "providers": provider_count,
                    "defaultProvider": providers["default"],
                    "system": system.is_ok(),
                    "vault": system.as_ref().map(|v| v["vault"]["initialized"].as_bool().unwrap_or(false)).unwrap_or(false),
                    "requests": requests.len(),
                    "exactSearch": exact.is_ok(),
                    "semanticSearch": semantic.is_ok(),
                })
            );
            return if ok {
                Ok(())
            } else {
                Err("Sprawdzenie API widoków nie przeszło.")
            };
        }
        Some("--check-tools") => {
            let listing = media::listing("~")
                .map(|value| value["entries"].as_array().map(|e| e.len()).unwrap_or(0));
            let exec = memphis_operator::run_native_tool(
                &desktop.runtime,
                "memphis_exec",
                json!({"command": "echo memphis-desktop-check"}),
                2,
            );
            let denied = memphis_operator::run_native_tool(
                &desktop.runtime,
                "memphis_exec",
                json!({"command": "echo nope"}),
                0,
            );
            let ok = listing.is_ok()
                && exec
                    .as_ref()
                    .is_ok_and(|payload| payload.contains("memphis-desktop-check"))
                && denied.is_err();
            println!(
                "{}",
                json!({
                    "ok": ok,
                    "listing": listing.is_ok(),
                    "execTier2": exec.as_ref().is_ok_and(|payload| payload.contains("memphis-desktop-check")),
                    "execTier0Denied": denied.is_err(),
                    "policyTier": policy.max(),
                })
            );
            return if ok {
                Ok(())
            } else {
                Err("Sprawdzenie narzędzi nie przeszło.")
            };
        }
        None => (),
        _ => return Err("Nieobsługiwany argument."),
    }
    tauri::Builder::default()
        .manage(desktop)
        .manage(policy)
        .manage(FlushOnClose(std::sync::atomic::AtomicBool::new(false)))
        .register_uri_scheme_protocol("memphis-media", |ctx, request| {
            let policy = ctx.app_handle().state::<Policy>();
            media::serve(&policy, &request)
        })
        .invoke_handler(tauri::generate_handler![
            desk,
            desk_note,
            desk_edit,
            skill_lab,
            desk_run,
            review_details,
            review_terminal,
            listen_close,
            close_ready,
            overview,
            models,
            history,
            sessions,
            search,
            providers,
            system,
            requests,
            chat,
            stop,
            tools,
            feature_catalog,
            operations,
            management,
            recovery,
            permissions,
            set_permissions,
            run_tool,
            list_dir
        ])
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window
                    .state::<Desktop>()
                    .active
                    .lock()
                    .is_ok_and(|v| v.is_some())
                {
                    api.prevent_close();
                    let _ = window.emit("turn-active", ());
                } else if window
                    .state::<FlushOnClose>()
                    .0
                    .load(std::sync::atomic::Ordering::Acquire)
                {
                    api.prevent_close();
                    let _ = window.emit("flush-before-close", ());
                }
            }
        })
        .run(context)
        .map_err(|_| "Nie można otworzyć okna Memphis.")
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
