//! P3 reference for a single profile. Neither replay nor apply dispatches work.
#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod access;
pub mod object;
pub mod pulse;
use serde::Serialize;

pub const MAX_BYTES: usize = 1 << 20;
const WINDOW: u64 = 3600;
const PAUSE: u64 = 60;
const LOW: u64 = 10;
const RECOVER: u64 = 20;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Limit {
    pub value: u64,
    pub source: u64,
    pub supersedes: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct State {
    seq: u64,
    now: u64,
    halted: bool,
    limited: bool,
    pending: u64,
    sample_floor: u64,
    last_result: u64,
    first_good: u64,
    limit: Limit,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Invalid;

#[derive(Clone, Copy)]
enum Input {
    Set(u64, u64),
    Receipt {
        id: u64,
        applied: bool,
    },
    Halt(bool),
    Sample {
        stamp: u64,
        quality: Quality,
        reserve: u64,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Quality {
    Ok,
    Fault,
    Unknown,
}

#[derive(Clone, Copy)]
pub struct Event {
    seq: u64,
    now: u64,
    input: Input,
}

fn number(word: &str) -> Result<u64, Invalid> {
    if word.len() > 1 && word.starts_with('0') || !word.bytes().all(|c| c.is_ascii_digit()) {
        return Err(Invalid);
    }
    word.parse().map_err(|_| Invalid)
}

pub fn parse_event(line: &str) -> Result<Event, Invalid> {
    if line.len() > 128 {
        return Err(Invalid);
    }
    let mut fields = line.split(' ');
    let mut take = || fields.next().ok_or(Invalid);
    let seq = number(take()?)?;
    let now = number(take()?)?;
    let input = match take()? {
        "limit" => Input::Set(number(take()?)?, number(take()?)?),
        op @ ("applied" | "refused") => Input::Receipt {
            id: number(take()?)?,
            applied: op == "applied",
        },
        "halt" => Input::Halt(true),
        "resume" => Input::Halt(false),
        "sample" => {
            let stamp = number(take()?)?;
            let quality = match take()? {
                "ok" => Quality::Ok,
                "fault" => Quality::Fault,
                "unknown" => Quality::Unknown,
                _ => return Err(Invalid),
            };
            let reserve = number(take()?)?;
            if stamp == 0 || reserve > 100 {
                return Err(Invalid);
            }
            Input::Sample {
                stamp,
                quality,
                reserve,
            }
        }
        _ => return Err(Invalid),
    };
    if fields.next().is_some() {
        return Err(Invalid);
    }
    Ok(Event { seq, now, input })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Proposal {
    id: u64,
    action: &'static str,
}

pub struct Transition {
    before: State,
    after: State,
    reason: &'static str,
    proposal: Option<Proposal>,
}

impl Transition {
    pub fn proposal(&self) -> Option<Proposal> {
        self.proposal
    }

    fn propose(&mut self, action: &'static str) {
        self.after.pending = self.after.seq;
        self.proposal = Some(Proposal {
            id: self.after.seq,
            action,
        });
    }

    fn sample(
        &mut self,
        stamp: u64,
        quality: Quality,
        reserve: u64,
        recovery: u64,
    ) -> &'static str {
        let s = &mut self.after;
        if s.halted {
            return "halted";
        }
        if s.pending != 0 {
            return "reconcile";
        }
        if stamp <= s.last_result || !(s.now.saturating_sub(WINDOW)..=s.now).contains(&stamp) {
            s.first_good = 0;
            return "out_of_window";
        }
        if stamp <= s.sample_floor {
            return "old_sample";
        }
        s.sample_floor = stamp;
        let previous_good = core::mem::take(&mut s.first_good);
        let cooling = s.last_result != 0 && s.now - s.last_result < PAUSE;
        let pressure = quality == Quality::Fault || reserve <= LOW;
        match (quality, pressure, s.limited) {
            (Quality::Unknown, _, _) => "unknown",
            (_, true, true) => "still_limited",
            (_, true, false) if cooling => "cooldown",
            (_, true, false) => {
                self.propose("shed_optional");
                if quality == Quality::Fault {
                    "shed_for_fault"
                } else {
                    "shed_for_reserve"
                }
            }
            (_, false, false) => "steady",
            (_, false, true) if reserve < recovery => "reserve_low",
            (_, false, true) if previous_good == 0 || s.now - previous_good > WINDOW => {
                s.first_good = stamp;
                "confirm_recovery"
            }
            (_, false, true) if cooling => {
                s.first_good = previous_good;
                "cooldown"
            }
            (_, false, true) => {
                self.propose("restore_optional");
                "restore_optional"
            }
        }
    }
}

pub fn decide(s: &State, event: Event) -> Result<Transition, Invalid> {
    decide_at(s, event, RECOVER)
}

pub fn decide_at(s: &State, event: Event, recovery: u64) -> Result<Transition, Invalid> {
    if recovery <= LOW || recovery > 100 {
        return Err(Invalid);
    }
    if s.seq.checked_add(1) != Some(event.seq) || event.now < s.now.max(1) {
        return Err(Invalid);
    }
    let mut change = Transition {
        before: *s,
        after: State {
            seq: event.seq,
            now: event.now,
            ..*s
        },
        reason: "",
        proposal: None,
    };
    let next = &mut change.after;
    change.reason = match event.input {
        Input::Set(expected, value) if !s.halted && expected == s.limit.source => {
            next.limit = Limit {
                value,
                source: event.seq,
                supersedes: expected,
            };
            "limit_recorded"
        }
        Input::Halt(stop) => {
            next.halted = stop;
            next.first_good = 0;
            if stop {
                "halted"
            } else {
                next.sample_floor = event.now;
                "resumed"
            }
        }
        Input::Receipt { id, applied } if id != 0 && id == s.pending => {
            next.pending = 0;
            next.limited ^= applied;
            next.last_result = event.now;
            if applied {
                "applied"
            } else {
                "refused"
            }
        }
        Input::Sample {
            stamp,
            quality,
            reserve,
        } => change.sample(stamp, quality, reserve, recovery),
        _ => return Err(Invalid),
    };
    Ok(change)
}

pub fn apply(s: &mut State, change: Transition) -> Result<&'static str, Invalid> {
    if *s != change.before {
        return Err(Invalid);
    }
    *s = change.after;
    Ok(change.reason)
}

pub enum Access {
    Owner,
    Guest,
}

pub fn view(s: &State, access: Access) -> Option<Limit> {
    (matches!(access, Access::Owner) && s.limit.source != 0).then_some(s.limit)
}

#[derive(Debug, Serialize)]
pub struct Report {
    schema: u8,
    decision: &'static str,
    pub state: State,
}

#[derive(Debug, Serialize)]
pub struct Comparison {
    pub report: Report,
    proposal: Option<Proposal>,
    pub owner: Option<Limit>,
    guest: Option<Limit>,
}

pub fn replay(history: &[u8]) -> Result<Comparison, Invalid> {
    if history.is_empty() {
        return Err(Invalid);
    }
    Ok(fold(history)?.0)
}

#[derive(Debug, Serialize)]
pub struct PolicyReplay {
    schema: u8,
    pub recovery: u64,
    pub frame: Comparison,
}

pub fn replay_policy(history: &[u8]) -> Result<PolicyReplay, Invalid> {
    if history.len() > MAX_BYTES {
        return Err(Invalid);
    }
    let text = core::str::from_utf8(history).map_err(|_| Invalid)?;
    let (header, events) = text.split_once('\n').ok_or(Invalid)?;
    if events.is_empty() || header.len() > 128 {
        return Err(Invalid);
    }
    let header = header.strip_suffix('\r').unwrap_or(header);
    let recovery = number(header.strip_prefix("policy 2 ").ok_or(Invalid)?)?;
    let (frame, _) = fold_at(events.as_bytes(), recovery)?;
    Ok(PolicyReplay {
        schema: 2,
        recovery,
        frame,
    })
}

fn fold(history: &[u8]) -> Result<(Comparison, Option<Input>), Invalid> {
    fold_at(history, RECOVER)
}

fn fold_at(history: &[u8], recovery: u64) -> Result<(Comparison, Option<Input>), Invalid> {
    if history.len() > MAX_BYTES || !history.is_ascii() {
        return Err(Invalid);
    }
    let text = core::str::from_utf8(history).map_err(|_| Invalid)?;
    let mut state = State::default();
    let mut decision = "";
    let mut proposal = None;
    let mut observation = None;
    for raw in text.split_terminator('\n') {
        let event = parse_event(raw.strip_suffix('\r').unwrap_or(raw))?;
        let change = decide_at(&state, event, recovery)?;
        match event.input {
            Input::Halt(false) => observation = None,
            Input::Sample { .. } if change.after.sample_floor > state.sample_floor => {
                observation = Some(event.input);
            }
            _ => {}
        }
        proposal = change.proposal();
        decision = apply(&mut state, change)?;
    }
    Ok((
        Comparison {
            report: Report {
                schema: 1,
                decision,
                state,
            },
            proposal,
            owner: view(&state, Access::Owner),
            guest: view(&state, Access::Guest),
        },
        observation,
    ))
}
