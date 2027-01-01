//! One local S1 connection. The supervisor owns the private directory.
//! The journal is opened only by Blood. No key is persisted or exported.
use memphis_core::{block::Block, chain::MemoryChain, signature::sign_block};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::unix::net::UnixListener;

fn run() -> Option<()> {
    let signing = match std::env::args().nth(1)?.as_str() {
        "sign" => true,
        "verify" => false,
        _ => return None,
    };
    let mut secret = [0; 32];
    if signing {
        getrandom::fill(&mut secret).ok()?;
    }
    let listener = UnixListener::bind("s1.sock").ok()?;
    println!("ready");
    let (mut socket, _) = listener.accept().ok()?;
    let mut reader = BufReader::new(socket.try_clone().ok()?);
    let mut history = MemoryChain::new("journal");
    for index in 0..10_000 {
        let mut line = Vec::new();
        reader
            .by_ref()
            .take(1025)
            .read_until(b'\n', &mut line)
            .ok()?;
        if line.len() > 1024 || line.pop()? != b'\n' {
            return None;
        }
        let mut block: Block = serde_json::from_slice(&line).ok()?;
        if block.index != index || block.chain != history.name {
            return None;
        }
        if signing {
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
        if accepted.signer != history.blocks.first()?.signer {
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
    let last = history.blocks.last()?;
    println!("{} {} {}", history.len(), last.signer.as_ref()?, last.hash);
    Some(())
}

fn main() {
    if run().is_none() {
        std::process::exit(2);
    }
}
