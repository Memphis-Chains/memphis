//! Private per-profile playbooks. Signals can suggest text, never grant a tool
//! or install a skill. Only an explicit export writes a compatible v1 package.
use super::{short, Desk, Result, STALE, STORE};
use crate::policy::{self, QueuedRequest};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::path::Path;

const DAY: i64 = 86_400_000;
const EXPIRED: &str = "Zmieniły się pomiary. Odśwież propozycje przed decyzją.";
const EXPORT: &str =
    "Nie zapisano całego pakietu. Sprawdź katalog szkiców. Istniejące pliki pozostają bez zmian.";

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Signal {
    ToolErrorRate,
    ProviderErrorRate,
}

#[derive(Serialize, Deserialize, PartialEq, Clone, Copy)]
#[serde(deny_unknown_fields)]
pub struct Evidence {
    signal: Signal,
    times: [i64; 2],
}

#[derive(Serialize, Deserialize)]
struct Skill {
    id: String,
    name: String,
    description: String,
    workflow: Vec<String>,
    source: Option<Evidence>,
    paused: bool,
    helpful: Option<bool>,
}

#[derive(Default, Serialize, Deserialize)]
struct Lab {
    skills: Vec<Skill>,
    hidden_until: BTreeMap<Signal, i64>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Save {
        name: String,
        description: String,
        workflow: Vec<String>,
        source: Option<Evidence>,
    },
    Dismiss {
        source: Evidence,
    },
    Pause {
        id: String,
        paused: bool,
    },
    Feedback {
        id: String,
        helpful: bool,
    },
    Remove {
        id: String,
    },
    Prepare {
        id: String,
    },
    Export {
        id: String,
    },
}

impl Lab {
    fn proposals(&self, evidence: &Value, now: i64) -> Vec<Evidence> {
        let mut out = vec![];
        for (signal, key) in [
            (Signal::ToolErrorRate, "tool_error_rate"),
            (Signal::ProviderErrorRate, "provider_error_rate"),
        ] {
            let Ok(times) = serde_json::from_value::<[i64; 2]>(evidence[key].clone()) else {
                continue;
            };
            if times[0] > now - DAY
                && times[0] < times[1]
                && times[1] <= now
                && !self
                    .skills
                    .iter()
                    .any(|s| s.source.is_some_and(|e| e.signal == signal))
                && self.hidden_until.get(&signal).copied().unwrap_or_default() <= now
            {
                out.push(Evidence { signal, times });
            }
        }
        out
    }

    fn find(&mut self, id: &str) -> Result<&mut Skill> {
        self.skills.iter_mut().find(|s| s.id == id).ok_or(STALE)
    }

    fn edit(&mut self, change: Change, evidence: &Value, now: i64, key: String) -> Result<()> {
        match change {
            Change::Save {
                name,
                description,
                workflow,
                source,
            } => {
                if source.is_some_and(|item| !self.proposals(evidence, now).contains(&item)) {
                    return Err(EXPIRED);
                }
                if !short(&name, 80)
                    || !short(&description, 240)
                    || !(1..=8).contains(&workflow.len())
                    || !workflow.iter().all(|step| short(step, 300))
                {
                    return Err("Podaj nazwę, cel i od 1 do 8 kroków po maksymalnie 300 znaków.");
                }
                if self.skills.len() >= 64 {
                    return Err("Profil zawiera już 64 umiejętności lokalne.");
                }
                if self
                    .skills
                    .iter()
                    .any(|s| s.name.trim().to_lowercase() == name.trim().to_lowercase())
                {
                    return Err("W profilu jest już umiejętność o tej nazwie.");
                }
                self.skills.insert(
                    0,
                    Skill {
                        id: format!("desktop-{key}"),
                        name,
                        description,
                        workflow,
                        source,
                        paused: false,
                        helpful: None,
                    },
                );
            }
            Change::Dismiss { source } => {
                if !self.proposals(evidence, now).contains(&source) {
                    return Err(EXPIRED);
                }
                self.hidden_until.insert(source.signal, now + DAY);
            }
            Change::Pause { id, paused } => self.find(&id)?.paused = paused,
            Change::Feedback { id, helpful } => {
                let skill = self.find(&id)?;
                skill.helpful = Some(helpful);
                if !helpful {
                    skill.paused = true;
                }
            }
            Change::Remove { id } => {
                if let Some(source) = self.find(&id)?.source {
                    self.hidden_until.insert(source.signal, now + DAY);
                }
                self.skills.retain(|s| s.id != id);
            }
            Change::Prepare { .. } | Change::Export { .. } => return Err(STALE),
        }
        Ok(())
    }
}

impl Skill {
    fn text(&self) -> String {
        let mut text = format!("Umiejętność: {}\nCel: {}", self.name, self.description);
        for (i, step) in self.workflow.iter().enumerate() {
            text.push_str(&format!("\n{}. {step}", i + 1));
        }
        text
    }

    fn export(&self, base: &Path) -> Result<String> {
        // Never accept a path, tool list, script or replacement flag from IPC.
        let id = self.id.strip_prefix("desktop-").ok_or(EXPORT)?;
        if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err(EXPORT);
        }
        let root = base.join("skill-drafts");
        match fs::DirBuilder::new().mode(0o700).create(&root) {
            Ok(()) => (),
            Err(e)
                if e.kind() == std::io::ErrorKind::AlreadyExists
                    && root.symlink_metadata().is_ok_and(|m| m.is_dir()) =>
            {
                ()
            }
            _ => return Err(EXPORT),
        }
        let dir = root.join(&self.id);
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&dir)
            .map_err(|_| EXPORT)?;
        let manifest = json!({
            "schemaVersion":1,"id":self.id,"name":self.name,"description":self.description,
            "workflow":self.workflow,"tags":["desktop"],"tools":[],"promptHints":[],"examples":[],"notes":[]
        });
        let write = |file: &str, data: &str| {
            let mut f = OpenOptions::new()
                .create_new(true)
                .write(true)
                .mode(0o600)
                .open(dir.join(file))
                .map_err(|_| EXPORT)?;
            f.write_all(data.as_bytes())
                .and_then(|_| f.sync_all())
                .map_err(|_| EXPORT)
        };
        write("SKILL.md", &format!("# {}\n\n{}\n", self.name, self.text()))?;
        write("manifest.json", &manifest.to_string())?;
        Ok(format!(
            "memphis-desktop/skill-drafts/{}/manifest.json",
            self.id
        ))
    }
}

impl Desk {
    pub fn skills(
        &mut self,
        revision: i64,
        change: Option<Change>,
        state: Result<Option<Value>>,
        permission: QueuedRequest,
    ) -> Result<Value> {
        let now = chrono::Utc::now().timestamp_millis();
        let evidence = state
            .ok()
            .flatten()
            .map(|s| s["skillEvidence"].clone())
            .unwrap_or_default();
        let tx = self
            .db
            .transaction_with_behavior(if change.is_some() {
                TransactionBehavior::Immediate
            } else {
                TransactionBehavior::Deferred
            })
            .map_err(|_| STORE)?;
        let row: Option<(i64, String)> = tx
            .query_row(
                "SELECT rev,content FROM skill_lab WHERE profile=?",
                [&self.profile],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|_| STORE)?;
        let (mut rev, mut lab) = match row {
            Some((rev, text)) => (rev, serde_json::from_str::<Lab>(&text).map_err(|_| STORE)?),
            None => (0, Lab::default()),
        };
        if let Some(action) = change {
            if rev != revision {
                return Err(STALE);
            }
            match action {
                Change::Prepare { ref id } | Change::Export { ref id } => {
                    let skill = lab.find(id)?;
                    if skill.paused {
                        return Err("Umiejętność jest wstrzymana.");
                    }
                    if matches!(action, Change::Prepare { .. }) {
                        return Ok(json!({"text":skill.text()}));
                    }
                    return permission.dispatch(|tier| {
                        if tier < 2 {
                            return Err("Eksport pakietu wymaga poziomu narzędzi 2.");
                        }
                        let file = skill.export(&policy::directory().ok_or(EXPORT)?)?;
                        Ok(json!({"file":file}))
                    })?;
                }
                action => {
                    let key = tx
                        .query_row("SELECT lower(hex(randomblob(16)))", [], |row| row.get(0))
                        .map_err(|_| STORE)?;
                    lab.edit(action, &evidence, now, key)?;
                    rev += 1;
                    let content = serde_json::to_string(&lab).map_err(|_| STORE)?;
                    tx.execute("INSERT INTO skill_lab VALUES(?,?,?) ON CONFLICT(profile) DO UPDATE SET rev=excluded.rev,content=excluded.content",
                        params![self.profile,rev,content]).map_err(|_|STORE)?;
                }
            }
        }
        tx.commit().map_err(|_| STORE)?;
        Ok(
            json!({"revision":rev,"measured":evidence.is_object(),"proposals":lab.proposals(&evidence,now),"skills":lab.skills}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::fixture;
    use super::*;
    use crate::policy::Policy;

    fn run(desk: &mut Desk, revision: i64, change: Option<Change>, state: &Value) -> Result<Value> {
        desk.skills(
            revision,
            change,
            Ok(Some(state.clone())),
            Policy::at(0).request()?,
        )
    }

    fn draft(source: Option<Evidence>) -> Change {
        Change::Save {
            name: "Sprawdź".into(),
            description: "Gdy działanie się przerwało".into(),
            workflow: vec!["Sprawdź skutek".into()],
            source,
        }
    }

    #[test]
    fn only_a_current_pair_can_be_accepted_or_dismissed() {
        let now = 2 * DAY;
        let mut lab = Lab::default();
        for pair in [
            [now, now],
            [now, now - 1],
            [now - 1, now + 1],
            [now - DAY, now],
        ] {
            assert!(lab
                .proposals(&json!({"tool_error_rate":pair}), now)
                .is_empty());
        }
        let evidence = json!({"provider_error_rate":[now-1000,now],"unexpected":"hidden"});
        let proposal = lab.proposals(&evidence, now)[0];
        assert_eq!(
            serde_json::to_value(proposal).unwrap()["signal"],
            "provider_error_rate"
        );
        assert_eq!(
            lab.edit(draft(Some(proposal)), &Value::Null, now, "a".into()),
            Err(EXPIRED)
        );
        lab.edit(
            Change::Dismiss { source: proposal },
            &evidence,
            now,
            "".into(),
        )
        .unwrap();
        assert!(lab.proposals(&evidence, now).is_empty());
        assert_eq!(
            lab.edit(draft(Some(proposal)), &evidence, now, "b".into()),
            Err(EXPIRED)
        );
        let next = json!({"provider_error_rate":[now+1,now+2]});
        assert_eq!(lab.proposals(&next, now + DAY).len(), 1);
    }

    #[test]
    fn one_choice_per_revision_stays_local_and_a_negative_review_blocks_reuse() {
        fixture("skill-review", |dir| {
            let path = dir.join("one.db");
            let mut desk = Desk::at(dir, &path).unwrap();
            let now = chrono::Utc::now().timestamp_millis();
            let state =
                json!({"failureKey":"private","skillEvidence":{"tool_error_rate":[now-100,now]}});
            let view = run(&mut desk, 0, None, &state).unwrap();
            assert!(!view.to_string().contains("private"));
            assert_eq!(view["revision"], 0);
            let source = serde_json::from_value(view["proposals"][0].clone()).unwrap();
            let saved = run(&mut desk, 0, Some(draft(Some(source))), &state).unwrap();
            let id = saved["skills"][0]["id"].as_str().unwrap().to_string();
            assert_eq!(saved["proposals"], json!([]));
            let mut other = Desk::at(dir, &path).unwrap();
            assert_eq!(run(&mut other, 0, Some(draft(None)), &state), Err(STALE));
            assert_eq!(
                run(
                    &mut other,
                    1,
                    Some(Change::Export { id: id.clone() }),
                    &state
                ),
                Err("Eksport pakietu wymaga poziomu narzędzi 2.")
            );
            let prepare = || Some(Change::Prepare { id: id.clone() });
            assert!(run(&mut desk, 1, prepare(), &state).unwrap()["text"]
                .as_str()
                .unwrap()
                .contains("Sprawdź skutek"));
            let feedback = Change::Feedback {
                id: id.clone(),
                helpful: false,
            };
            let review = run(&mut desk, 1, Some(feedback), &state).unwrap();
            assert_eq!(review["skills"][0]["paused"], true);
            assert!(run(&mut other, 2, prepare(), &state).is_err());
            let mut separate = Desk::at(dir, &dir.join("other.db")).unwrap();
            assert_eq!(
                run(&mut separate, 0, None, &state).unwrap()["skills"],
                json!([])
            );
            run(
                &mut desk,
                2,
                Some(Change::Pause {
                    id: id.clone(),
                    paused: false,
                }),
                &state,
            )
            .unwrap();
            assert!(run(&mut desk, 3, prepare(), &state).is_ok());
            let removed = run(
                &mut desk,
                3,
                Some(Change::Remove { id: id.clone() }),
                &state,
            )
            .unwrap();
            assert_eq!(removed["skills"], json!([]));
            assert_eq!(removed["proposals"], json!([]));
        });
    }

    #[test]
    fn draft_cannot_request_tools_paths_or_implicit_effects() {
        for extra in ["tools", "path", "installed", "force"] {
            let mut request = json!({"kind":"save","name":"a","description":"b","workflow":["c"]});
            request[extra] = json!(true);
            assert!(serde_json::from_value::<Change>(request).is_err());
        }
        let mut lab = Lab::default();
        let change = Change::Save {
            name: "a".into(),
            description: "b".into(),
            workflow: vec!["a\nb".into()],
            source: None,
        };
        assert!(lab.edit(change, &Value::Null, 0, "a".into()).is_err());
    }

    #[test]
    fn export_cannot_overwrite_and_omits_evidence() {
        fixture("skill-package", |base| {
            let mut lab = Lab::default();
            let evidence = json!({"tool_error_rate":[DAY-2,DAY]});
            lab.edit(
                draft(Some(lab.proposals(&evidence, DAY)[0])),
                &evidence,
                DAY,
                "a".repeat(32),
            )
            .unwrap();
            let skill = &lab.skills[0];
            skill.export(base).unwrap();
            let package = base.join("skill-drafts").join(&skill.id);
            let file = package.join("manifest.json");
            let manifest: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
            assert_eq!(manifest["schemaVersion"], 1);
            assert_eq!(manifest["tools"], json!([]));
            assert!(manifest.get("source").is_none());
            assert!(package.join("SKILL.md").is_file());
            assert_eq!(skill.export(base), Err(EXPORT));
            lab.skills[0].id = "desktop-../../invalid".into();
            assert_eq!(lab.skills[0].export(base), Err(EXPORT));
        });
    }
}
