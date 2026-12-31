//! Private desktop state, separate from the operator schema. Each engine
//! database has its own board and each draft has its own optimistic revision.
use crate::engine::{validate_session, Result, Turn};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
use std::path::Path;

pub mod skills;

const STORE: &str = "Nie można odczytać lub zapisać lokalnego obszaru pracy.";
const STALE: &str = "Dane zmieniły się w innym oknie. Odśwież obszar pracy.";
const MISSING: &str = "Nie znaleziono elementu projektu.";

#[derive(Default, Serialize, Deserialize)]
struct Board {
    projects: Vec<Project>,
    tasks: Vec<Task>,
    timeline: Vec<Event>,
    sources: Vec<Source>,
}

#[derive(Serialize, Deserialize)]
struct Project {
    id: String,
    name: String,
    goal: String,
    budget: Option<u64>,
}
#[derive(Default, Serialize, Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum Category {
    #[default]
    Memory,
    Chat,
    File,
}
#[derive(Serialize, Deserialize)]
struct Source {
    #[serde(default)]
    category: Category,
    project: String,
    reference: String,
}
#[derive(Serialize, Deserialize)]
struct Event {
    at: String,
    project: String,
    text: String,
}
#[derive(Serialize, Deserialize)]
struct Task {
    id: String,
    project: String,
    prompt: String,
    provider: String,
    model: Option<String>,
    effort: Option<String>,
    priority: bool,
    after: Option<String>,
    session: String,
    status: Status,
    owner: Option<u32>,
    actual: Option<String>,
    tokens: Option<u64>,
    estimated: bool,
}
#[derive(Serialize, Deserialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum Status {
    Queued,
    Running,
    Review,
    Check,
    Done,
    Cancelled,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Project {
        name: String,
        goal: String,
        budget: Option<u64>,
    },
    Task {
        project: String,
        prompt: String,
        provider: String,
        model: Option<String>,
        effort: Option<String>,
        priority: bool,
        after: Option<String>,
    },
    Resolve {
        id: String,
        accept: bool,
    },
    Pin {
        #[serde(default)]
        category: Category,
        project: String,
        reference: String,
        remove: bool,
    },
}

pub struct Desk {
    db: Connection,
    profile: String,
}

fn short(text: &str, max: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= max && !text.chars().any(char::is_control)
}
fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

impl Board {
    fn record(&mut self, project: &str, text: String) {
        self.timeline.insert(
            0,
            Event {
                at: now(),
                project: project.into(),
                text,
            },
        );
        self.timeline.truncate(250);
    }
    fn project(&self, id: &str) -> Result<()> {
        self.projects
            .iter()
            .any(|p| p.id == id)
            .then_some(())
            .ok_or(MISSING)
    }
    fn change(&mut self, change: Change, key: String) -> Result<()> {
        match change {
            Change::Project { name, goal, budget } => {
                let name = name.trim().to_owned();
                if !short(&name, 80)
                    || goal.chars().count() > 500
                    || self.projects.len() >= 100
                    || budget.is_some_and(|v| v == 0 || v > 1_000_000_000)
                {
                    return Err("Sprawdź nazwę, cel i budżet projektu.");
                }
                if self
                    .projects
                    .iter()
                    .any(|p| p.name.to_lowercase() == name.to_lowercase())
                {
                    return Err("Projekt o tej nazwie już istnieje.");
                }
                self.record(&key, format!("Utworzono projekt · {name}"));
                self.projects.push(Project {
                    id: key,
                    name,
                    goal,
                    budget,
                });
            }
            Change::Task {
                project,
                prompt,
                provider,
                model,
                effort,
                priority,
                after,
            } => {
                self.project(&project)?;
                if prompt.trim().is_empty()
                    || prompt.chars().count() > 8000
                    || !short(&provider, 80)
                    || model.as_ref().is_some_and(|m| !short(m, 256))
                    || effort.as_ref().is_some_and(|s| !short(s, 32))
                    || self.tasks.len() >= 500
                {
                    return Err("Sprawdź polecenie i model. Limit wynosi 500 zadań.");
                }
                if let Some(dep) = &after {
                    if !self.tasks.iter().any(|t| {
                        t.project == project && t.id == *dep && t.status != Status::Cancelled
                    }) {
                        return Err("Zależność musi należeć do tego projektu.");
                    }
                }
                self.record(&project, format!("Dodano zadanie · {}", &key[..8]));
                self.tasks.push(Task {
                    session: format!("desktop-{key}"),
                    id: key,
                    project,
                    prompt,
                    provider,
                    model,
                    effort,
                    priority,
                    after,
                    status: Status::Queued,
                    owner: None,
                    actual: None,
                    tokens: None,
                    estimated: false,
                });
            }
            Change::Resolve { id, accept } => {
                let task = self.tasks.iter_mut().find(|t| t.id == id).ok_or(MISSING)?;
                if task.status == Status::Running
                    && task.owner.is_some_and(|pid| {
                        Path::new(&format!("/proc/{pid}"))
                            .try_exists()
                            .unwrap_or(true)
                    })
                {
                    return Err("Sprawdź okno, które wykonuje zadanie. Proces jest nadal aktywny.");
                }
                task.status = match (task.status, accept) {
                    (Status::Review, true) => Status::Done,
                    (Status::Queued | Status::Check | Status::Review | Status::Running, false) => {
                        Status::Cancelled
                    }
                    _ => return Err("Nie można zmienić tego stanu zadania."),
                };
                let project = task.project.clone();
                let action = if accept {
                    "Przyjęto wynik"
                } else {
                    "Zamknięto bez akceptacji"
                };
                self.record(&project, format!("{action} · {}", &id[..8]));
            }
            Change::Pin {
                category,
                project,
                reference,
                remove,
            } => {
                self.project(&project)?;
                if category == Category::Chat {
                    validate_session(&reference)?;
                }
                if category == Category::File && !Path::new(&reference).is_absolute() {
                    return Err("Wskaż plik z przeglądarki.");
                }
                if !short(
                    &reference,
                    if category == Category::File {
                        4096
                    } else {
                        300
                    },
                ) {
                    return Err("Brak prawidłowego identyfikatora źródła.");
                }
                let existing = self.sources.iter().position(|s| {
                    s.category == category && s.project == project && s.reference == reference
                });
                match (remove, existing) {
                    (true, Some(i)) => {
                        self.sources.remove(i);
                    }
                    (false, None) if self.sources.len() < 500 => self.sources.push(Source {
                        category,
                        project: project.clone(),
                        reference,
                    }),
                    _ => return Err("Sprawdź listę źródeł projektu."),
                }
                self.record(
                    &project,
                    if remove {
                        "Odpięto źródło"
                    } else {
                        "Przypięto źródło"
                    }
                    .into(),
                );
            }
        }
        Ok(())
    }
}

impl Desk {
    pub fn open(path: &Path) -> Result<Self> {
        let base = crate::policy::directory().ok_or(STORE)?;
        Self::at(&base, path)
    }
    fn at(base: &Path, path: &Path) -> Result<Self> {
        if !path.is_absolute() || !base.is_absolute() {
            return Err(STORE);
        }
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(base)
            .map_err(|_| STORE)?;
        let file = base.join("workspace-v1.sqlite3");
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&file)
        {
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(_) => return Err(STORE),
        }
        let info = fs::symlink_metadata(&file).map_err(|_| STORE)?;
        if !info.is_file() || info.permissions().mode() & 0o077 != 0 {
            return Err(STORE);
        }
        let db = Connection::open_with_flags(
            &file,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .map_err(|_| STORE)?;
        db.busy_timeout(std::time::Duration::from_secs(3))
            .map_err(|_| STORE)?;
        db.execute_batch("PRAGMA secure_delete=ON;
          CREATE TABLE IF NOT EXISTS boards(profile TEXT PRIMARY KEY, rev INTEGER NOT NULL, content TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS skill_lab(profile TEXT PRIMARY KEY, rev INTEGER NOT NULL, content TEXT NOT NULL);
          CREATE TABLE IF NOT EXISTS notes(profile TEXT NOT NULL, session TEXT NOT NULL, rev INTEGER NOT NULL,
            title TEXT NOT NULL,draft TEXT NOT NULL,PRIMARY KEY(profile,session));").map_err(|_|STORE)?;
        Ok(Self {
            db,
            profile: path.to_str().ok_or(STORE)?.into(),
        })
    }
    fn read(db: &Connection, profile: &str) -> Result<(i64, Board)> {
        let data = db
            .query_row(
                "SELECT rev,content FROM boards WHERE profile=?",
                [profile],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|_| STORE)?;
        match data {
            Some((rev, text)) => Ok((rev, serde_json::from_str(&text).map_err(|_| STORE)?)),
            None => Ok((0, Board::default())),
        }
    }
    fn update<T>(
        &mut self,
        expected: Option<i64>,
        f: impl FnOnce(&mut Board) -> Result<T>,
    ) -> Result<(Value, T)> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| STORE)?;
        let (rev, mut board) = Self::read(&tx, &self.profile)?;
        if expected.is_some_and(|r| r != rev) {
            return Err(STALE);
        }
        let result = f(&mut board)?;
        let text = serde_json::to_string(&board).map_err(|_| STORE)?;
        if text.len() > 8 * 1024 * 1024 {
            return Err("Przekroczono limit rozmiaru obszaru pracy.");
        }
        tx.execute("INSERT INTO boards VALUES (?,?,?) ON CONFLICT(profile) DO UPDATE SET rev=excluded.rev,content=excluded.content",
            params![self.profile,rev+1,text]).map_err(|_|STORE)?;
        tx.commit().map_err(|_| STORE)?;
        Ok((json!({"revision":rev+1,"board":board}), result))
    }
    pub fn load(&self) -> Result<Value> {
        let (rev, board) = Self::read(&self.db, &self.profile)?;
        let mut stmt = self
            .db
            .prepare("SELECT session,rev,title,draft FROM notes WHERE profile=?")
            .map_err(|_| STORE)?;
        let notes = stmt
            .query_map([&self.profile], |r| {
                Ok(json!({
                    "session":r.get::<_,String>(0)?,"revision":r.get::<_,i64>(1)?,
                    "title":r.get::<_,String>(2)?,"draft":r.get::<_,String>(3)?
                }))
            })
            .map_err(|_| STORE)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|_| STORE)?;
        Ok(json!({"revision":rev,"board":board,"notes":notes}))
    }
    pub fn note(&self, session: &str, revision: i64, title: &str, draft: &str) -> Result<i64> {
        if !session.is_empty() {
            validate_session(session)?;
        }
        if (!title.is_empty() && !short(title, 120))
            || draft.chars().count() > 32000
            || revision < 0
        {
            return Err("Nieprawidłowy tytuł lub szkic.");
        }
        let changed=if revision==0 {
            self.db.execute("INSERT INTO notes VALUES(?,?,1,?,?) ON CONFLICT(profile,session) DO NOTHING",
                params![self.profile,session,title,draft])
        } else {
            self.db.execute("UPDATE notes SET rev=rev+1,title=?,draft=? WHERE profile=? AND session=? AND rev=?",
                params![title,draft,self.profile,session,revision])
        }.map_err(|_|STORE)?;
        if changed != 1 {
            return Err("Szkic zmienił się w innym oknie. Skopiuj tekst i otwórz okno ponownie.");
        }
        Ok(revision + 1)
    }
    pub fn change(&mut self, revision: i64, change: Change) -> Result<Value> {
        let key = self
            .db
            .query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))
            .map_err(|_| STORE)?;
        self.update(Some(revision), |b| b.change(change, key))
            .map(|r| r.0)
    }
    pub fn start(&mut self, revision: i64, id: &str) -> Result<Turn> {
        self.update(Some(revision), |b| {
            let index = b.tasks.iter().position(|t| t.id == id).ok_or(MISSING)?;
            let t = &b.tasks[index];
            if t.status != Status::Queued {
                return Err("To zadanie opuściło kolejkę.");
            }
            if let Some(dep) = &t.after {
                if !b
                    .tasks
                    .iter()
                    .any(|d| d.id == *dep && d.status == Status::Done && d.project == t.project)
                {
                    return Err("Najpierw zaakceptuj wynik poprzedniego zadania.");
                }
            }
            let turn = Turn::assignment(
                t.session.clone(),
                t.prompt.clone(),
                t.provider.clone(),
                t.model.clone(),
                t.effort.clone(),
            );
            let project = t.project.clone();
            b.tasks[index].status = Status::Running;
            b.tasks[index].owner = Some(std::process::id());
            b.record(&project, format!("Przekazano do silnika · {}", &id[..8]));
            Ok(turn)
        })
        .map(|r| r.1)
    }
    pub fn finish(&mut self, id: &str, result: Option<&Value>) -> Result<()> {
        self.update(None, |b| {
            let t = b
                .tasks
                .iter_mut()
                .find(|t| t.id == id && t.status == Status::Running)
                .ok_or(STALE)?;
            t.status = Status::Check;
            t.owner = None;
            let mut action = "Sprawdź przebieg";
            if let Some(v) = result.filter(|v| {
                v["session"] == t.session
                    && v["degraded"] == false
                    && v["text"].as_str().is_some_and(|s| !s.trim().is_empty())
            }) {
                t.tokens = v["tokens"].as_u64();
                t.estimated = v["usage"]["estimated"] == true;
                t.actual = v["model"].as_str().map(str::to_owned);
                t.status = Status::Review;
                action = "Odpowiedź do odbioru";
            }
            let project = t.project.clone();
            b.record(&project, format!("{action} · {}", &id[..8]));
            Ok(())
        })
        .map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    pub(super) fn fixture(name: &str, f: impl FnOnce(&Path)) {
        let path =
            std::env::temp_dir().join(format!("memphis-mission-{name}-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        f(&path);
        fs::remove_dir_all(path).unwrap();
    }
    fn db(dir: &Path) -> Desk {
        Desk::at(dir, &dir.join("operator.sqlite")).unwrap()
    }
    fn project(d: &mut Desk) -> String {
        d.change(
            0,
            Change::Project {
                name: "Memphis".into(),
                goal: "Odbiór".into(),
                budget: Some(50),
            },
        )
        .unwrap()["board"]["projects"][0]["id"]
            .as_str()
            .unwrap()
            .into()
    }
    fn add(d: &mut Desk, rev: i64, project: &str, after: Option<String>) -> String {
        let r = d
            .change(
                rev,
                Change::Task {
                    project: project.into(),
                    prompt: "Sprawdź wynik".into(),
                    provider: "ollama".into(),
                    model: Some("test".into()),
                    priority: true,
                    effort: None,
                    after,
                },
            )
            .unwrap();
        r["board"]["tasks"].as_array().unwrap().last().unwrap()["id"]
            .as_str()
            .unwrap()
            .into()
    }
    #[test]
    fn drafts_survive_reopen_and_never_cross_profiles_or_lose_newer_edits() {
        fixture("draft", |path| {
            let d = db(path);
            assert_eq!(d.note("", 0, "", "Łódź 東京"), Ok(1));
            assert_eq!(d.note("desktop-a", 0, "Plan", "Dzisiaj"), Ok(1));
            assert!(d.note("desktop-a", 0, "Plan", "wczoraj").is_err());
            assert!(d.note("../other", 0, "", "x").is_err());
            let other = Desk::at(path, &path.join("different.sqlite")).unwrap();
            assert_eq!(other.load().unwrap()["notes"], json!([]));
            drop(d);
            let d = db(path);
            assert!(d.load().unwrap()["notes"]
                .as_array()
                .unwrap()
                .iter()
                .any(|e| e["draft"] == "Łódź 東京"));
            assert_eq!(d.note("desktop-a", 1, "Zmieniony", ""), Ok(2));
            assert!(!d.load().unwrap().to_string().contains("Dzisiaj"));
            assert_eq!(
                fs::metadata(path.join("workspace-v1.sqlite3"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
            assert!(!path.join("operator.sqlite").exists());
        });
    }
    #[test]
    fn one_claim_then_review_before_dependents_can_start() {
        fixture("claim", |path| {
            let mut d = db(path);
            let p = project(&mut d);
            let a = add(&mut d, 1, &p, None);
            let b = add(&mut d, 2, &p, Some(a.clone()));
            assert!(d.start(3, &b).is_err());
            d.start(3, &a).unwrap();
            let mut other = db(path);
            assert!(other.start(3, &a).is_err());
            assert!(other.start(4, &a).is_err());
            assert!(other
                .change(
                    4,
                    Change::Resolve {
                        id: a.clone(),
                        accept: false
                    }
                )
                .is_err());
            d.finish(&a,Some(&json!({"session":format!("desktop-{a}"),"text":"private response","model":"test","degraded":false,"tokens":7}))).unwrap();
            assert!(d.start(5, &b).is_err());
            assert!(!d.load().unwrap().to_string().contains("private response"));
            let r = d
                .change(
                    5,
                    Change::Resolve {
                        id: a,
                        accept: true,
                    },
                )
                .unwrap();
            assert_eq!(r["board"]["tasks"][0]["tokens"], 7);
            d.start(6, &b).unwrap();
            d.finish(&b, None).unwrap();
            assert_eq!(d.load().unwrap()["board"]["tasks"][1]["status"], "check");
            assert!(d
                .change(
                    8,
                    Change::Resolve {
                        id: b.clone(),
                        accept: true
                    }
                )
                .is_err());
            assert!(d.start(8, &b).is_err());
        });
    }
    #[test]
    fn sources_and_tasks_are_local_to_a_real_project() {
        fixture("project", |path| {
            let mut d = db(path);
            let p = project(&mut d);
            let pin = |project: String, remove| Change::Pin {
                project,
                category: Category::Memory,
                reference: "journal #8".into(),
                remove,
            };
            assert!(d.change(1, pin("missing".into(), false)).is_err());
            d.change(1, pin(p.clone(), false)).unwrap();
            assert!(d.change(2, pin(p.clone(), false)).is_err());
            assert_eq!(
                db(path).load().unwrap()["board"]["sources"][0]["reference"],
                "journal #8"
            );
            d.change(2, pin(p.clone(), true)).unwrap();
            let bad = Change::Pin {
                project: p.clone(),
                category: Category::File,
                reference: "../relative".into(),
                remove: false,
            };
            assert!(d.change(3, bad).is_err());
            let id = add(&mut d, 3, &p, None);
            d.start(4, &id).unwrap();
            d.finish(
                &id,
                Some(&json!({"session":format!("desktop-{id}"),"text":"degraded","degraded":true})),
            )
            .unwrap();
            assert_eq!(d.load().unwrap()["board"]["tasks"][0]["status"], "check");
            assert!(db(path).load().unwrap()["board"]["sources"]
                .as_array()
                .unwrap()
                .is_empty());
        });
    }
}
