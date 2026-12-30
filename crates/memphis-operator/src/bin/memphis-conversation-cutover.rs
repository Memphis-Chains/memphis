//! Dedicated conversation-only entrypoint for a future enrolled versioned
//! launcher. No TUI slash commands, daemon, tools or schema migrations.
use memphis_operator::{
    conversation_cutover_acknowledge_unknown, conversation_cutover_health,
    conversation_cutover_recovery_review, OperatorRuntime,
};
use std::io::{self, Read};
use std::process::ExitCode;

fn run() -> Result<(), String> {
    let runtime = OperatorRuntime::from_env();
    let config = runtime.config();
    let args: Vec<_> = std::env::args().skip(1).collect();
    let report = match args.as_slice() {
        [flag] if flag == "--activation-health" => {
            let health = conversation_cutover_health(config).map_err(|error| error.to_string())?;
            println!("{health}");
            return Ok(());
        }
        [flag] if flag == "--recovery-review-fixture" => {
            conversation_cutover_recovery_review(config)
        }
        [flag, id, confirm]
            if flag == "--acknowledge-unknown-fixture"
                && confirm == "--confirm-effects-unknown" =>
        {
            conversation_cutover_acknowledge_unknown(config, id)
        }
        [flag, session] if flag == "--chat" => {
            if config.env("MEMPHIS_CODE_CUTOVER_MODE") != Some("no-ddl") {
                return Err("code-only entrypoint requires a verified no-DDL lease".into());
            }
            if session.is_empty()
                || session.len() > 128
                || !session
                    .bytes()
                    .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b'-' | b'_' | b'.'))
            {
                return Err("invalid session ID".into());
            }
            let mut input = String::new();
            io::stdin()
                .take(1024 * 1024 + 1)
                .read_to_string(&mut input)
                .map_err(|_| "unable to read input")?;
            runtime.fixture_conversation(session, &input)
        }
        _ => return Err("invalid conversation fixture command or missing confirmation".into()),
    }
    .map_err(|error| error.to_string())?;
    println!("{report}");
    Ok(())
}

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::from(75)
        }
    }
}
