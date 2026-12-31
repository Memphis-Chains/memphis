//! Native Blood window. The existing operator owns credentials, settings, the
//! conversation store and the active turn. No HTTP listener or shell commands.
use crate::{
    conversations,
    engine::{self, Desktop, Result, Turn},
    policy::Policy,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Command, Stdio},
    sync::{atomic::AtomicBool, mpsc, Arc},
    time::{SystemTime, UNIX_EPOCH},
};

const CLOSED: &str = "Zamknięto połączenie z oknem Blood.";
const INVALID: &str = "Nieprawidłowe żądanie okna Blood.";
const BOUND: usize = 2 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    action: String,
    text: String,
    index: usize,
    effort: String,
}

fn packet(kind: &str, text: &str, items: Vec<String>) -> Value {
    json!({"kind":kind, "text":text, "items":items})
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| row[key].as_str().map(String::from))
        .collect()
}

fn session() -> String {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("desktop-blood-{stamp}-{}", std::process::id())
}

struct Window<'a> {
    desktop: &'a Desktop,
    policy: &'a Policy,
    version: &'a str,
    session: String,
    sessions: Vec<String>,
}

impl Window<'_> {
    fn handle(
        &mut self,
        req: Request,
        flag: Option<Arc<AtomicBool>>,
        pipe: &mut impl Write,
    ) -> Result<Value> {
        let d = self.desktop;
        let runtime = &d.runtime;
        engine::admitted(runtime)?;
        let models = || d.models.lock().map_err(|_| INVALID);
        let selected = || models()?.get(req.index).cloned().ok_or(INVALID);
        match req.action.as_str() {
            "init" | "discover" => {
                if req.action == "discover" {
                    let choices = engine::discover(runtime);
                    *models()? = choices;
                }
                let names = models()?
                    .iter()
                    .map(|m| match (&m.provider[..], &m.model) {
                        ("local-fallback", _) => "Tryb diagnostyczny".to_owned(),
                        (_, Some(name)) => format!("{} · {name}", m.provider),
                        _ => m.provider.clone(),
                    })
                    .collect();
                Ok(packet(
                    "models",
                    &format!("v{}  ·  Tier {}", self.version, self.policy.max()),
                    names,
                ))
            }
            "levels" => {
                let info = json!(selected()?);
                let items = info["levels"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|s| s.as_str().map(String::from))
                    .collect();
                Ok(packet(
                    "levels",
                    info["effort"].as_str().unwrap_or_default(),
                    items,
                ))
            }
            "new" => {
                self.session = session();
                Ok(packet("new", "", vec![]))
            }
            "chat" => {
                let choice = selected()?;
                let effort = (!req.effort.is_empty()).then_some(req.effort);
                let turn = Turn::assignment(
                    self.session.clone(),
                    req.text,
                    choice.provider.clone(),
                    choice.model.clone(),
                    effort,
                );
                let flag = flag.ok_or(INVALID)?;
                let mut writing = false;
                let mut pending = false;
                let result = engine::generate(runtime.clone(), turn, choice, &flag, |event| {
                    let phase = event["phase"].as_str().unwrap_or("");
                    let label = match phase {
                        "waiting" => "Czekam na model".to_owned(),
                        "thinking" => "Model analizuje".to_owned(),
                        "start" => {
                            pending = true;
                            format!(
                                "●  {}  ·  {}",
                                event["call"],
                                event["tool"].as_str().unwrap_or_default()
                            )
                        }
                        "end" => {
                            pending = false;
                            let outcome = if event["failed"] == true {
                                "Błąd"
                            } else {
                                "Wykonano"
                            };
                            format!("{}  ·  {}  ·  {} ms", event["call"], outcome, event["ms"])
                        }
                        "partial" => "Odpowiedź częściowa".to_owned(),
                        _ if event["text"].is_string() && !writing => {
                            "Pisanie odpowiedzi".to_owned()
                        }
                        _ => return,
                    };
                    writing = phase.is_empty();
                    if send(pipe, &packet("activity", &label, vec![phase.to_owned()])).is_err() {
                        flag.store(true, std::sync::atomic::Ordering::Release);
                    }
                });
                if pending {
                    send(
                        pipe,
                        &packet("activity", "Wynik akcji nieznany", vec!["end".into()]),
                    )?;
                }
                let reply = result?;
                Ok(packet(
                    "chat",
                    reply["text"].as_str().ok_or(INVALID)?,
                    vec![],
                ))
            }
            "search" => {
                let data = engine::search(runtime, &req.text, None, None)?;
                let results = data
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|h| {
                        let name = h["chain"].as_str().unwrap_or("Memphis");
                        let text = h["snippet"]
                            .as_str()
                            .filter(|s| !s.is_empty())
                            .or_else(|| h["summary"].as_str())
                            .unwrap_or_default();
                        format!("{name}  ·  {}\n{text}", h["index"])
                    })
                    .collect();
                Ok(packet("search", "", results))
            }
            "sessions" => {
                let rows =
                    conversations::sessions(&runtime.config().database_path, &req.text, &[], None)
                        .map_err(|_| "Nie można odczytać historii.")?;
                self.sessions = strings(&rows["rows"], "id");
                let titles = rows["rows"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|row| {
                        let id = row["id"].as_str().unwrap_or_default();
                        if !id.starts_with("desktop-") {
                            return id.to_owned();
                        }
                        let timestamp = row["updated_at"].as_str().unwrap_or_default();
                        let date = timestamp
                            .chars()
                            .take(16)
                            .collect::<String>()
                            .replace('T', " ");
                        let suffix = id.rsplit('-').next().unwrap_or_default();
                        format!("{date} · {}", suffix.chars().take(6).collect::<String>())
                    })
                    .collect();
                Ok(packet("sessions", "", titles))
            }
            "open" => {
                let id = self.sessions.get(req.index).ok_or(INVALID)?;
                engine::validate_session(id)?;
                let history = conversations::history(&runtime.config().database_path, id, None)
                    .map_err(|_| "Nie można otworzyć rozmowy.")?;
                let mut entries = vec![];
                for item in history["rows"].as_array().into_iter().flatten() {
                    entries.push(item["role"].as_str().unwrap_or_default().to_owned());
                    entries.push(item["text"].as_str().unwrap_or_default().to_owned());
                }
                let response = packet("open", id, entries);
                if serde_json::to_vec(&response).map_err(|_| INVALID)?.len() >= BOUND {
                    return Err("Historia jest zbyt długa. Otwórz ją w Memphis Desktop.");
                }
                self.session = id.clone();
                Ok(response)
            }
            "overview" => {
                let info = engine::overview(runtime)?;
                let values = ["chains", "blocks", "entries"]
                    .map(|k| info[k].to_string())
                    .to_vec();
                Ok(packet(
                    "overview",
                    info["provider"].as_str().unwrap_or_default(),
                    values,
                ))
            }
            _ => Err(INVALID),
        }
    }
}

fn send(pipe: &mut impl Write, value: &Value) -> Result<()> {
    let mut bytes = serde_json::to_vec(value).map_err(|_| INVALID)?;
    if bytes.len() >= BOUND {
        return Err("Wynik jest zbyt duży. Sprawdź historię w Memphis Desktop.");
    }
    bytes.push(b'\n');
    pipe.write_all(&bytes).map_err(|_| CLOSED)
}

pub fn run(desktop: &Desktop, policy: &Policy, version: &str) -> Result<()> {
    let bin = std::env::current_exe()
        .map_err(|_| CLOSED)?
        .with_file_name("memphis-blood");
    let mut command = Command::new(bin);
    command
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    // Forward display settings only. In particular do not inherit runtime
    // credentials, the writer admission descriptor, or arbitrary GTK modules.
    for name in [
        "DISPLAY",
        "XAUTHORITY",
        "WAYLAND_DISPLAY",
        "XDG_RUNTIME_DIR",
        "LANG",
        "LC_ALL",
        "GDK_BACKEND",
        "GDK_SCALE",
        "GDK_DPI_SCALE",
        "HOME",
        "TMPDIR",
    ] {
        if let Some(value) = std::env::var_os(name) {
            command.env(name, value);
        }
    }
    // The launcher may have inherited a writer-admission FD. It is not a GUI capability.
    #[cfg(unix)]
    if let Some(fd) = desktop
        .runtime
        .config()
        .env("MEMPHIS_WRITER_ADMISSION_FD")
        .and_then(|v| v.parse::<i32>().ok())
        .filter(|n| *n > 2)
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: close(2) is async-signal-safe. The admitted descriptor has
        // been checked by Desktop::new and is owned by the parent only.
        unsafe {
            command.pre_exec(move || {
                unsafe extern "C" {
                    fn close(fd: i32) -> i32;
                }
                close(fd);
                Ok(())
            });
        }
    }
    let mut child = command
        .spawn()
        .map_err(|_| "Nie można uruchomić okna. Zbuduj Memphis Blood.")?;
    let mut input = child.stdin.take().ok_or(CLOSED)?;
    let mut output = BufReader::new(child.stdout.take().ok_or(CLOSED)?);
    let status = std::thread::scope(|scope| {
        let (tx, rx) = mpsc::sync_channel::<(Request, Option<Arc<AtomicBool>>)>(16);
        let worker = scope.spawn(move || {
            let mut window = Window {
                desktop,
                policy,
                version,
                session: session(),
                sessions: vec![],
            };
            for (req, flag) in rx {
                let action = req.action.clone();
                let response = window.handle(req, flag, &mut input);
                if action == "chat" {
                    let Ok(mut active) = desktop.active.lock() else {
                        break;
                    };
                    *active = None;
                }
                let result = response.and_then(|reply| send(&mut input, &reply));
                if let Err(message) = result {
                    if send(&mut input, &packet("error", message, vec![action])).is_err() {
                        break;
                    }
                }
            }
        });
        let result = loop {
            let mut line = String::new();
            match output.by_ref().take(256 * 1024).read_line(&mut line) {
                Ok(0) => break Ok(()),
                Ok(_) if line.ends_with('\n') => {}
                _ => break Err(INVALID),
            }
            let Ok(req) = serde_json::from_str::<Request>(&line) else {
                break Err(INVALID);
            };
            if req.action == "cancel" {
                desktop.cancel();
                continue;
            }
            // Reserve a generation before enqueueing, so a fast cancel or
            // closing the window also cancels a turn waiting behind a read.
            let flag = if req.action == "chat" {
                let Ok(flag) = desktop.start() else {
                    break Err(INVALID);
                };
                Some(flag)
            } else {
                None
            };
            if tx.try_send((req, flag)).is_err() {
                break Err(INVALID);
            }
        };
        drop(tx);
        desktop.cancel();
        if result.is_err() {
            let _ = child.kill();
        }
        worker.join().map_err(|_| CLOSED)?;
        result
    });
    let outcome = child.wait().map_err(|_| CLOSED)?;
    status?;
    if outcome.success() {
        Ok(())
    } else {
        Err(CLOSED)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renderer_cannot_supply_a_provider_path_or_tier() {
        let wire = json!({"action":"chat","index":1,"text":"abc", "effort":"high"});
        assert!(serde_json::from_value::<Request>(wire.clone()).is_ok());
        for key in ["path", "provider", "tier", "session"] {
            let mut other = wire.clone();
            other[key] = json!("override");
            assert!(serde_json::from_value::<Request>(other).is_err());
        }
    }

    #[test]
    fn multiline_text_stays_inside_one_packet() {
        let mut bytes = Vec::new();
        let reply = packet("chat", "tekst\nżółw", vec![]);
        send(&mut bytes, &reply).unwrap();
        assert_eq!(bytes.iter().filter(|b| **b == b'\n').count(), 1);
        assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), reply);
        let mut oversized = Vec::new();
        assert!(send(&mut oversized, &packet("chat", &"a".repeat(BOUND), vec![])).is_err());
        assert!(oversized.is_empty());
    }
}
