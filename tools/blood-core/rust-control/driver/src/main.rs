//! Linux-only driver for the synthetic P2 and P3 vectors.
#![forbid(unsafe_code)]

use memphis_control::access::{authorize, Grant, Policy};
use memphis_control::object::Object;
use memphis_control::{replay, Limit, MAX_BYTES};
use rustix::fs::{renameat_with, RenameFlags, CWD};
use rustix::net::sockopt::socket_peercred;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::io::{self, Read, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::process::ExitCode;
use std::time::SystemTime;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Control {
    grant: Object<Grant>,
    policy: Object<Policy>,
    store_path: String,
    store_uid: u32,
    store_pid: i32,
}

fn read_object<T: DeserializeOwned>(input: impl Read) -> Option<T> {
    let mut bytes = Vec::new();
    input.take(4097).read_to_end(&mut bytes).ok()?;
    if bytes.len() > 4096 {
        return None;
    }
    object(&bytes)
}

fn object<T: DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    Some(serde_json::from_slice::<Object<T>>(bytes).ok()?.0)
}

fn write_line(mut out: impl Write, value: &impl Serialize) -> io::Result<()> {
    let mut data = serde_json::to_vec(value)?;
    data.push(b'\n');
    out.write_all(&data)
}

fn peer(stream: &UnixStream) -> Option<(u32, i32)> {
    let cred = socket_peercred(stream).ok()?;
    Some((cred.uid.as_raw(), cred.pid.as_raw_nonzero().get()))
}

fn now() -> Option<i64> {
    SystemTime::UNIX_EPOCH
        .elapsed()
        .ok()?
        .as_secs()
        .try_into()
        .ok()
}

fn read_limit(client: &UnixStream) -> Option<Limit> {
    let identity = peer(client)?;
    let query = read_object(client)?;
    let c: Control = read_object(io::stdin().lock())?;
    let at = now()?;
    let Object(grant) = c.grant;
    let key = authorize(&query, &grant, &c.policy.0, identity, at)?;
    let store = UnixStream::connect(&c.store_path).ok()?;
    let start = now()?;
    if peer(&store)? != (c.store_uid, c.store_pid) || !(at..grant.expires).contains(&start) {
        return None;
    }
    write_line(&store, &key).ok()?;
    let row = read_object(&store)?;
    if !(start..grant.expires).contains(&now()?) {
        return None;
    }
    key.project(row)
}

fn run() -> io::Result<u8> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if let [op, socket] = &args[..] {
        if op == "p2" {
            // Single-use process in the supervisor's private directory.
            rustix::process::umask(rustix::fs::Mode::from_raw_mode(0o177));
            // bind(2) creates a pathname before listen(2). Publish only the
            // ready listener, atomically, without replacing an existing entry.
            let staging = format!("{socket}.pending");
            let listener = UnixListener::bind(&staging)?;
            renameat_with(
                CWD,
                staging.as_str(),
                CWD,
                socket.as_str(),
                RenameFlags::NOREPLACE,
            )?;
            let (client, _) = listener.accept()?;
            write_line(&client, &read_limit(&client))?;
            return Ok(0);
        }
    }
    let [op] = &args[..] else { return Ok(2) };
    let mut data = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut data)?;
    if op == "pulse" {
        if data.len() > MAX_BYTES {
            return Ok(2);
        }
        let Some(input) = object(&data) else {
            return Ok(2);
        };
        let Ok(view) = memphis_control::pulse::assess(input) else {
            return Ok(2);
        };
        write_line(io::stdout().lock(), &view)?;
        return Ok(0);
    }
    if op == "p5" {
        let Ok(result) = memphis_control::replay_policy(&data) else {
            return Ok(2);
        };
        write_line(io::stdout().lock(), &result)?;
        return Ok(0);
    }
    let Ok(result) = replay(&data) else {
        return Ok(2);
    };
    let out = io::stdout().lock();
    match op.as_str() {
        "p3" => write_line(out, &result)?,
        "replay" => write_line(out, &result.report)?,
        "recall" => write_line(out, &result.owner)?,
        _ => return Ok(2),
    }
    Ok(0)
}

fn main() -> ExitCode {
    ExitCode::from(run().unwrap_or(3))
}
