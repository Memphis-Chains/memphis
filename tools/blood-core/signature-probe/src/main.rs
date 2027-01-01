//! Linux P4 test bridge. No profile, filesystem, or persistent signing identity.
use memphis_core::{
    block::{Block, BlockData, BlockType},
    signature::sign_block,
    soul::validate_block_strict,
};
use serde::Deserialize;
use std::io::{self, Read};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    signer: String,
    tip: String,
    blocks: Vec<Block>,
}

fn verify(s: Snapshot) -> bool {
    if s.signer.is_empty() || s.blocks.last().is_none_or(|b| b.hash != s.tip) {
        return false;
    }
    let mut previous = None;
    for block in &s.blocks {
        if block.chain != "journal"
            || !matches!(block.data.block_type, BlockType::Journal)
            || block.signer.as_ref() != Some(&s.signer)
            || validate_block_strict(block, previous).is_err()
        {
            return false;
        }
        previous = Some(block);
    }
    true
}

fn fixture() -> Vec<Block> {
    let mut secret = [0; 32];
    getrandom::fill(&mut secret).expect("OS randomness");
    let mut prev_hash = "0".repeat(64);
    let mut blocks = Vec::new();
    for content in [
        "Mój budżet na długi miesiąc to trzydzieści złotych.",
        "Zażółć gęślą jaźń.",
        "Budżet budżet",
        "Zmiana \"planu\" jutro",
    ] {
        let mut block = Block {
            index: blocks.len() as u64,
            timestamp: "2027-01-01T00:00:00Z".into(),
            chain: "journal".into(),
            prev_hash,
            hash: String::new(),
            signer: None,
            signature: None,
            data: BlockData {
                block_type: BlockType::Journal,
                content: content.into(),
                tags: vec!["p4".into()],
            },
        };
        sign_block(&mut block, &secret).expect("sign fixture");
        prev_hash = block.hash.clone();
        blocks.push(block);
    }
    blocks
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("fixture") {
        serde_json::to_writer(io::stdout(), &fixture()).unwrap();
        return;
    }
    let mut bytes = Vec::new();
    let ok = io::stdin().take(1_048_577).read_to_end(&mut bytes).is_ok()
        && bytes.len() <= 1_048_576
        && serde_json::from_slice(&bytes).is_ok_and(verify);
    if !ok {
        std::process::exit(1);
    }
}
