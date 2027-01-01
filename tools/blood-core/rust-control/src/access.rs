//! The caller supplies policy and kernel observations separately from the query.
use super::Limit;
use alloc::string::String;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Query {
    schema: u64,
    op: String,
    case_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    uid: u32,
    pid: i32,
    profile: String,
    device: String,
    epoch: u64,
    pub expires: i64,
    case_id: String,
    owner: bool,
    read_limit: bool,
    export_limit: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Policy {
    profile: String,
    device: String,
    epoch: u64,
    revoked: bool,
    audience: String,
}

#[derive(Serialize)]
pub struct Lookup<'a> {
    profile: &'a str,
    case_id: &'a str,
}

fn id(value: &str) -> bool {
    (1..=64).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

pub fn authorize<'a>(
    q: &Query,
    g: &'a Grant,
    p: &Policy,
    peer: (u32, i32),
    now: i64,
) -> Option<Lookup<'a>> {
    let export = match p.audience.as_str() {
        "local" => true,
        "model" => g.export_limit,
        _ => false,
    };
    let allowed = export
        && g.read_limit
        && g.owner
        && !p.revoked
        && q.schema == 1
        && q.op == "limit"
        && g.pid > 0
        && peer == (g.uid, g.pid)
        && (1..g.expires).contains(&now)
        && g.epoch != 0
        && g.epoch == p.epoch
        && id(&g.profile)
        && g.profile == p.profile
        && id(&g.device)
        && g.device == p.device
        && id(&g.case_id)
        && g.case_id == q.case_id;
    allowed.then_some(Lookup {
        profile: &g.profile,
        case_id: &g.case_id,
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Row {
    profile: String,
    case_id: String,
    value: u64,
    source: u64,
    supersedes: u64,
}

impl Lookup<'_> {
    pub fn project(&self, row: Row) -> Option<Limit> {
        (row.profile == self.profile
            && row.case_id == self.case_id
            && row.source.checked_sub(1) == Some(row.supersedes))
        .then_some(Limit {
            value: row.value,
            source: row.source,
            supersedes: row.supersedes,
        })
    }
}
