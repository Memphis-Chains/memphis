//! One local S1 or S2 connection. The launcher owns the private directory.
//! The journal is opened only by Blood. No key is persisted or exported.
use memphis_core::{block::Block, chain::MemoryChain, signature::sign_block};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixListener;

fn run() -> Option<()> {
    let (series, can_sign) = match std::env::args().nth(1)?.as_str() {
        "sign" => (false, true),
        "verify" => (false, false),
        "series-sign" => (true, true),
        "series-verify" => (true, false),
        _ => return None,
    };
    let mut signing = can_sign && !series;
    let mut secret = [0; 32];
    if signing {
        getrandom::fill(&mut secret).ok()?;
    }
    let listener = UnixListener::bind("s1.sock").ok()?;
    println!("ready");
    let (mut socket, _) = listener.accept().ok()?;
    let mut reader = BufReader::new(socket.try_clone().ok()?);
    let mut history = MemoryChain::new("journal");
    let mut signed = 0;
    loop {
        let index = history.len() as u64;
        if !series && index == 10_000 {
            break;
        }
        let mut line = Vec::new();
        reader
            .by_ref()
            .take(1025)
            .read_until(b'\n', &mut line)
            .ok()?;
        if line.len() > 1024 || line.pop()? != b'\n' {
            return None;
        }
        if series && line == b"end" {
            if can_sign && signed == 0 {
                return None;
            }
            break;
        }
        if series && line == b"sign" && can_sign && !signing {
            getrandom::fill(&mut secret).ok()?;
            signing = true;
            socket.write_all(b"ok\n").ok()?;
            continue;
        }
        if index >= 30_000 {
            return None;
        }
        let mut block: Block = serde_json::from_slice(&line).ok()?;
        if block.index != index || block.chain != history.name {
            return None;
        }
        if signing {
            signed += 1;
            if signed > 10_000 {
                return None;
            }
            if !block.hash.is_empty() || block.signer.is_some() || block.signature.is_some() {
                return None;
            }
            sign_block(&mut block, &secret).ok()?;
        } else if serde_json::to_vec(&block).ok()? != line {
            // S1 writes this exact encoding. Never accept extra fields or ambiguous bytes.
            return None;
        }
        history.append_strict(block).ok()?;
        let accepted = history.blocks.last()?;
        // S2 pins each batch signer in Blood. S1 still requires one signer.
        if !series && accepted.signer != history.blocks.first()?.signer {
            return None;
        }
        let mut response = if signing {
            serde_json::to_vec(accepted).ok()?
        } else {
            accepted.hash.as_bytes().to_vec()
        };
        response.push(b'\n');
        socket.write_all(&response).ok()?;
    }
    // Independent receipt on the supervisor's pipe, never read from the journal.
    let receipt = if let Some(last) = history.blocks.last() {
        format!("{} {} {}", history.len(), last.signer.as_ref()?, last.hash)
    } else {
        format!("0  {}", "0".repeat(64))
    };
    if series {
        writeln!(socket, "{receipt}").ok()?;
    }
    println!("{receipt}");
    Some(())
}

fn main() {
    if run().is_none() {
        std::process::exit(2);
    }
}
