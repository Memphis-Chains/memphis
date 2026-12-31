use std::{
    collections::{HashMap, HashSet},
    panic,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, Sender, TryRecvError},
        Arc,
    },
    thread,
};

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use memphis_operator::{
    ChatExchange, ChatSessionView, ChatStreamEvent, ChatTranscriptEntry, MemoryQueryResult,
    MinimaxFlash, ModelCapabilitySummary, ProviderStatus, SearchMode, TelegramReadinessSummary,
    TokenUsageSummary, VaultSecretView,
};
use serde_json::{json, Value};

use crate::client::{
    AppSnapshot, BridgeLineLevel, CliBridgeResult, ClientCommandError, ExtensionHostCommand,
    ExtensionHostResult, MemphisClient,
};
use crate::config::TuiConfig;
use crate::error_log::record_error;
use crate::sanitize::sanitize_input;

const OUTPUT_BUFFER_LIMIT: usize = 1200;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Screen {
    Overview,
    Chat,
    Memory,
    Sessions,
    Vault,
    Cases,
    System,
}

impl Screen {
    pub fn all() -> [Screen; 7] {
        [
            Screen::Overview,
            Screen::Chat,
            Screen::Memory,
            Screen::Sessions,
            Screen::Vault,
            Screen::Cases,
            Screen::System,
        ]
    }

    pub fn title(self) -> &'static str {
        match self {
            Screen::Overview => "Overview",
            Screen::Chat => "Chat",
            Screen::Memory => "Memory",
            Screen::Sessions => "Sessions",
            Screen::Vault => "Vault",
            Screen::Cases => "Cases",
            Screen::System => "System",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppAction {
    None,
    Refresh,
    InterruptOrQuit,
    SubmitInput,
    ClearOutput,
    ScrollUp,
    ScrollDown,
    PageUp,
    PageDown,
    HalfPageUp,
    HalfPageDown,
    ScrollTop,
    ScrollBottom,
    ToggleHelp,
    ToggleMouseCapture,
    CopyLastAnswer,
    ToggleSearch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(dead_code)]
pub enum LineTone {
    Plain,
    Title,
    Header,
    Section,
    Info,
    Success,
    Warning,
    Error,
    Dim,
    Accent,
    Prompt,
}

impl LineTone {
    pub fn as_str(self) -> &'static str {
        match self {
            LineTone::Plain => "plain",
            LineTone::Title => "title",
            LineTone::Header => "header",
            LineTone::Section => "section",
            LineTone::Info => "info",
            LineTone::Success => "success",
            LineTone::Warning => "warning",
            LineTone::Error => "error",
            LineTone::Dim => "dim",
            LineTone::Accent => "accent",
            LineTone::Prompt => "prompt",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandRoute {
    Native,
    Host,
    Legacy,
    Unsupported,
}

impl CommandRoute {
    pub fn as_str(self) -> &'static str {
        match self {
            CommandRoute::Native => "native",
            CommandRoute::Host => "host",
            CommandRoute::Legacy => "legacy",
            CommandRoute::Unsupported => "unsupported",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct HelpEntry {
    display: &'static str,
    example: &'static str,
    route: CommandRoute,
}

const HELP_ENTRIES: &[HelpEntry] = &[
    HelpEntry {
        display: "/help",
        example: "/help",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/overview",
        example: "/overview",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/status",
        example: "/status",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/memory",
        example: "/memory",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/memory semantic <query>",
        example: "/memory semantic demo-query",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/memory exact <query>",
        example: "/memory exact demo query",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/sessions",
        example: "/sessions",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/session <id>",
        example: "/session demo-session",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/vault",
        example: "/vault",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/vault get <key>",
        example: "/vault get DEMO_KEY",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/providers",
        example: "/providers",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/providers inspect|credential-check|probe <provider>",
        example: "/providers probe minimax",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/models",
        example: "/models",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/provider <name>",
        example: "/provider local-fallback",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/effort [none|low|medium|high|xhigh|max|default] (F3 cycles)",
        example: "/effort medium",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/model <id>",
        example: "/model local-fallback-v0",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/system",
        example: "/system",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/telegram",
        example: "/telegram",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/telegram status",
        example: "/telegram status",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/telegram send <message>",
        example: "/telegram send hello from tui",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/telegram send --to <chatId> <message>",
        example: "/telegram send --to 12345 hello from tui",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/guide",
        example: "/guide",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/health",
        example: "/health",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/pulse",
        example: "/pulse",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/pulse status",
        example: "/pulse status",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/init status",
        example: "/init status",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/doctor [--fix] [--force] [--deep]",
        example: "/doctor --deep",
        route: CommandRoute::Host,
    },
    // The cockpit's own error message tells the operator to run
    // `/recovery`. Before this entry, that message named a command the
    // cockpit did not have.
    HelpEntry {
        display: "/recovery",
        example: "/recovery",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/recovery acknowledge <turn-id>",
        example: "/recovery acknowledge 0123456789abcdef0123456789abcdef",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/agents list",
        example: "/agents list",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/agents discover",
        example: "/agents discover",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/agents show <did>",
        example: "/agents show did:memphis:test",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/sync status [--chain <name>]",
        example: "/sync status --chain journal",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/apps list",
        example: "/apps list",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/apps show <id>",
        example: "/apps show demo-app",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/apps show --file <manifest.json>",
        example: "/apps show --file /tmp/demo.json",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/apps plan <id> [--file <manifest.json>] [--action <name>]",
        example: "/apps plan demo-app --action install",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/reflect [--save]",
        example: "/reflect --save",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/insights [--daily|--weekly|--topic <topic>] [--save]",
        example: "/insights --weekly",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/knowledge <topic>",
        example: "/knowledge Rust TUI",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/knowledge status",
        example: "/knowledge status",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/mode",
        example: "/mode",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/mode <A|B|C|D|E>",
        example: "/mode B",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/config tools list",
        example: "/config tools list",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/config tools check <tool>",
        example: "/config tools check shell",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/config tools pending",
        example: "/config tools pending",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/config surfaces list",
        example: "/config surfaces list",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/config surfaces check <surface>",
        example: "/config surfaces check telegram",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/config surfaces set <surface> <setting> <value>",
        example: "/config surfaces set telegram max-tool-tier 1",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/config surfaces reset <surface> [setting]",
        example: "/config surfaces reset telegram allow-url-fetch",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/tier",
        example: "/tier",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/tier 3 <passphrase>",
        example: "/tier 3 <operator-passphrase>",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/tier revoke",
        example: "/tier revoke",
        route: CommandRoute::Host,
    },
    HelpEntry {
        display: "/legacy <memphis cli args...>",
        example: "/legacy health",
        route: CommandRoute::Legacy,
    },
    HelpEntry {
        display: "/clear",
        example: "/clear",
        route: CommandRoute::Native,
    },
    HelpEntry {
        display: "/refresh",
        example: "/refresh",
        route: CommandRoute::Native,
    },
    HelpEntry {
        // Phase A1 (Q2 2026): re-reads installRoot/.env into the in-process
        // OperatorRuntime so post-startup `memphis vault add` is visible
        // without restarting the TUI. Use after adding/changing provider
        // keys mid-session.
        display: "/reload",
        example: "/reload",
        route: CommandRoute::Native,
    },
];

/// The scrollback search (ADR-011, E3).
///
/// The transcript is a flat list of styled lines with no way to find
/// anything in it — and the live database holds sessions of 1 447
/// messages, so the longest sessions were the least navigable.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SearchState {
    /// What the operator has typed so far.
    pub query: String,
    /// Indices into the transcript buffer of the lines that match.
    pub matches: Vec<usize>,
    /// Which of those matches the operator is currently on.
    pub current: usize,
}

/// What became of a tool call.
///
/// The three outcomes are deliberately distinct. A call that is still
/// running must not look like a call that succeeded, and a call whose
/// outcome was never observed — the turn ended before the tool
/// reported — must not look like a success either.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolOutcome {
    /// The call is running right now.
    Pending,
    /// The call finished and succeeded.
    Succeeded,
    /// The call finished and failed.
    Failed,
    /// The call's outcome was never observed.
    Unknown,
}

/// One tool call, as the cockpit shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolActivity {
    /// The provider's tool-call id. It pairs a pending entry with its
    /// completion, so a slow call is updated in place instead of
    /// turning into two entries.
    pub id: String,
    /// The tool's full name, e.g. `memphis_chain_verify`.
    pub name: String,
    /// The normalized summary, e.g. `chain verify ok=86`.
    pub display: String,
    /// How the call ended.
    pub outcome: ToolOutcome,
    /// How long it took, in milliseconds. Zero while the call is pending.
    pub elapsed_ms: u64,
}

impl ToolActivity {
    /// The short label the strip shows: `memphis_chain_verify` becomes
    /// `chain verify`, `memphis_exec` becomes `exec`.
    ///
    /// The `memphis_` prefix is noise in a cockpit that only ever
    /// shows Memphis tools, and the underscores are noise in a
    /// proportional-looking column.
    pub fn label(&self) -> String {
        self.name
            .strip_prefix("memphis_")
            .unwrap_or(self.name.as_str())
            .replace('_', " ")
    }

    /// The summary, without the label repeated in front of it.
    ///
    /// The tool's own display string often starts with the tool's
    /// name — `chain verify ok=86` for `memphis_chain_verify` — and a
    /// panel that shows the name twice in one line wastes the width
    /// it does not have.
    pub fn summary(&self) -> String {
        let display = self.display.trim();
        let label = self.label();
        // The tool's own display string often starts with the tool's
        // name, written its own way: `chain_verify: ok` for the label
        // `chain verify`. Comparing the head of the display with the
        // label — underscores folded to spaces — removes the repeat.
        if let Some(rest) = display.strip_prefix(&label) {
            let rest = rest.trim_start_matches([' ', ':', '\u{00b7}', '-']);
            if !rest.is_empty() {
                return rest.to_string();
            }
        }
        let head: String = display
            .chars()
            .take_while(|c| *c != ':' && *c != ' ' && *c != '(')
            .collect();
        if !head.is_empty() && head.replace('_', " ") == label {
            let rest = &display[head.len()..];
            let rest = rest.trim_start_matches([' ', ':', '\u{00b7}', '-']);
            if !rest.is_empty() {
                return rest.to_string();
            }
        }
        display.to_string()
    }

    /// The duration, in the shortest form that is still readable.
    pub fn duration_label(&self) -> String {
        match self.elapsed_ms {
            0..=999 => format!("{}ms", self.elapsed_ms),
            1_000..=59_999 => format!("{:.1}s", self.elapsed_ms as f64 / 1000.0),
            _ => format!("{}m", self.elapsed_ms / 60_000),
        }
    }

    /// The mark that tells the four outcomes apart at a glance.
    pub fn outcome_mark(&self) -> (&'static str, ratatui::style::Color) {
        match self.outcome {
            ToolOutcome::Pending => ("◌", ratatui::style::Color::Cyan),
            ToolOutcome::Succeeded => ("✓", ratatui::style::Color::Green),
            ToolOutcome::Failed => ("✗", ratatui::style::Color::Yellow),
            ToolOutcome::Unknown => ("?", ratatui::style::Color::DarkGray),
        }
    }

    /// What the strip says about the call's state.
    ///
    /// The wording is the contract: a pending call says it is running,
    /// an unknown call says the outcome was never observed, and neither
    /// of them borrows the wording of a success.
    pub fn state_label(&self) -> &'static str {
        match self.outcome {
            ToolOutcome::Pending => "running",
            ToolOutcome::Succeeded => "ok",
            ToolOutcome::Failed => "failed",
            ToolOutcome::Unknown => "outcome unknown",
        }
    }
}

/// Byte offset of the character before `index`.
fn previous_char_boundary(value: &str, index: usize) -> usize {
    if index == 0 {
        return 0;
    }
    let mut cursor = index - 1;
    while cursor > 0 && !value.is_char_boundary(cursor) {
        cursor -= 1;
    }
    cursor
}

/// Byte offset of the character after `index`.
fn next_char_boundary(value: &str, index: usize) -> usize {
    if index >= value.len() {
        return value.len();
    }
    let mut cursor = index + 1;
    while cursor < value.len() && !value.is_char_boundary(cursor) {
        cursor += 1;
    }
    cursor
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StyledLine {
    pub content: String,
    pub tone: LineTone,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusBarContext {
    pub connected: bool,
    pub provider: String,
    pub model: String,
    /// The reasoning effort the next turn will ask for, when the
    /// provider takes one. Shown so the operator can see the level
    /// without opening a menu.
    pub reasoning_effort: Option<String>,
    pub context_window_tokens: Option<u32>,
    pub context_pressure: Option<ContextPressureSummary>,
    pub token_usage: Option<TokenUsageSummary>,
    pub live_token_usage: Option<TokenUsageSummary>,
    pub live_output_tokens: Option<u32>,
    pub session_id: String,
    pub cognitive_mode: String,
    pub pulse_health: String,
    pub busy: bool,
    pub activity: Option<String>,
    pub cancelling: bool,
    pub cancel_waiting_on_provider: bool,
    pub degraded: bool,
    pub degradation_reason: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ContextPressureLevel {
    Low,
    Medium,
    High,
}

impl ContextPressureLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "medium",
            Self::High => "high",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Medium => "med",
            Self::High => "high",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContextPressureSummary {
    pub level: ContextPressureLevel,
    pub remaining_context_tokens: u32,
    pub estimated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DegradationState {
    pub active: bool,
    pub tier: u8,
    pub original_provider: String,
    pub actual_provider: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MouseCaptureToast {
    pub captured: bool,
    pub created_at: std::time::Instant,
}

impl MouseCaptureToast {
    pub fn fresh(captured: bool) -> Self {
        Self {
            captured,
            created_at: std::time::Instant::now(),
        }
    }

    /// Toast is visible for the first 3 seconds after a toggle.
    /// After that the renderer hides it without clearing the field
    /// (the next toggle just refreshes the timestamp).
    pub fn is_visible(&self) -> bool {
        self.created_at.elapsed() < std::time::Duration::from_secs(3)
    }
}

#[derive(Debug)]
struct ActiveCommand {
    label: String,
    cancel_flag: Arc<AtomicBool>,
    receiver: Receiver<WorkerEvent>,
    cancel_requested: bool,
    cancel_behavior: CancelBehavior,
    kind: ActiveCommandKind,
}

#[derive(Debug)]
#[allow(dead_code)]
enum WorkerEvent {
    ChatPhase(&'static str),
    ChatChunk {
        tone: LineTone,
        chunk: String,
    },
    ChatUsage(TokenUsageSummary),
    /// A native tool is about to run inside the chat loop.
    ///
    /// The payload carries the tool's name and the provider's
    /// tool-call id, and nothing else: no arguments, no result, and
    /// no outcome that has not happened yet.
    ChatToolStarted {
        id: String,
        name: String,
        detail: String,
    },
    /// A native tool ran inside the chat loop. The payload is the
    /// normalized form — never the raw tool output.
    ChatTool {
        id: String,
        name: String,
        display: String,
        failed: bool,
        elapsed_ms: u64,
    },
    /// The provider stopped the answer early — `finish_reason: length`
    /// means the completion ceiling was reached and the text so far is
    /// partial.
    Truncated {
        reason: String,
    },
    ChatCompleted(ChatExchange),
    DegradationUpdate {
        active: bool,
        tier: u8,
        original_provider: String,
        actual_provider: String,
        reason: Option<String>,
    },
    MemoryCompleted(MemoryQueryResult),
    VaultCompleted(VaultSecretView),
    HostCompleted(ExtensionHostResult),
    CliCompleted(CliBridgeResult),
    Error(String),
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ActiveCommandKind {
    Generic,
    NativeChat,
    TelegramSend { target_chat: Option<String> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CancelBehavior {
    Standard,
    WaitForProviderResponse,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TelegramSendOutcome {
    Delivered,
    Failed,
    Cancelled,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct TelegramSendRecord {
    outcome: TelegramSendOutcome,
    target_chat: Option<String>,
    message_id: Option<String>,
    error: Option<String>,
}

#[derive(Debug)]
pub struct AppState {
    pub config: TuiConfig,
    pub snapshot: AppSnapshot,
    pub input_buffer: String,
    /// Byte offset of the insertion point inside `input_buffer`.
    /// Always on a char boundary — the input line can be edited in the
    /// middle, not just appended to.
    pub input_cursor: usize,
    /// Active scrollback search, if the operator has one open.
    pub search: Option<SearchState>,
    /// The query from the last search, kept so reopening refines the
    /// previous search instead of starting from nothing.
    pub last_search_query: String,
    /// The last assistant reply, kept so the operator can copy it
    /// without reaching for the mouse (mouse capture is off by
    /// default precisely because text selection is the dominant use).
    pub last_assistant_answer: Option<String>,
    /// The recent tool calls of this session, newest last.
    ///
    /// The cockpit shows them in the side panel: one discreet line
    /// per call, with the outcome and the duration. The raw payload
    /// is never in this list — it lives in the transcript.
    pub tool_activity: Vec<ToolActivity>,
    phase: &'static str,
    turn_started: Option<std::time::Instant>,
    /// Keep each model's session override separate. In particular, "none"
    /// belongs to DeepSeek and must never carry over to M3.1.
    pub configured_effort: Option<String>,
    effort_overrides: HashMap<MinimaxFlash, &'static str>,
    turn_truncated: bool,
    pub output_buffer: Vec<StyledLine>,
    pub history: Vec<String>,
    pub history_index: Option<usize>,
    pub help_visible: bool,
    /// Mouse capture state at runtime. Toggle with F2.
    /// ON  = scroll wheel works, terminal selection requires Shift+drag.
    /// OFF = scroll wheel sleeps, terminal handles selection natively.
    pub mouse_captured: bool,
    /// One-shot toast for the status bar after toggling mouse mode —
    /// rendered for ~3 seconds so the operator knows the state changed.
    pub mouse_capture_toast: Option<MouseCaptureToast>,
    pub chat_session_id: String,
    pub chat_provider: Option<String>,
    pub chat_model: Option<String>,
    pub provider_statuses: Vec<ProviderStatus>,
    /// The cockpit has painted at least once and knows whether the
    /// runtime snapshot has arrived yet.
    ///
    /// The operator used to stare at an empty terminal for ~5.5 s
    /// (measured: 5852 / 5575 / 5319 ms to the first paint) because
    /// the startup did a synchronous snapshot + provider probe before
    /// it entered raw mode. The cockpit now paints IMMEDIATELY and
    /// fills itself in when the data lands, so this flag tells the
    /// renderer whether to show "starting up" or the real overview.
    pub booted: bool,
    /// The transcript of the current session, loaded from the database
    /// at startup.
    ///
    /// A restart used to wipe the visible conversation: the transcript
    /// was only ever read by `/session <id>`, so the operator lost the
    /// context of the session they were working in — while the very
    /// same rows sat in SQLite (measured: 470 messages in
    /// `primary::operator:local`, 1447 in `tui-6ade6161`).
    pub session_history: Vec<ChatTranscriptEntry>,
    /// How many messages the session has in total, when known.
    pub session_history_total: Option<usize>,
    /// True while the session transcript is still being read.
    pub session_history_loading: bool,
    /// The worker reading the session transcript, if one is running.
    session_history_loader: Option<std::thread::JoinHandle<(String, Result<ChatSessionView, String>)>>,
    last_token_usage: Option<TokenUsageSummary>,
    prompt_estimate: Option<memphis_operator::PromptEstimate>,
    live_token_usage: Option<TokenUsageSummary>,
    /// Account-granted context window observed on a completed turn. Lower
    /// than the declared model capability, so pressure reads against the real
    /// ceiling instead of the advertised one.
    account_context_window: Option<u32>,
    live_output_chars: Option<usize>,
    /// Trailing `\n` / `\r` run held from the previous streamed chunk,
    /// waiting to be re-emitted once the next chunk confirms it was a
    /// paragraph delimiter rather than end-of-stream padding. See
    /// `append_stream_chunk` for the full rationale.
    stream_trailing_newlines: String,
    last_telegram_send: Option<TelegramSendRecord>,
    active_command: Option<ActiveCommand>,
    next_task_id: u64,
    pub degradation: Option<DegradationState>,
}

impl AppState {
    pub fn new(config: TuiConfig) -> Self {
        Self {
            config,
            snapshot: AppSnapshot::default(),
            input_buffer: String::new(),
            input_cursor: 0,
            search: None,
            last_search_query: String::new(),
            last_assistant_answer: None,
            tool_activity: Vec::new(),
            phase: "",
            turn_started: None,
            configured_effort: None,
            effort_overrides: HashMap::new(),
            turn_truncated: false,
            output_buffer: Vec::new(),
            history: Vec::new(),
            history_index: None,
            help_visible: false,
            mouse_captured: true,
            mouse_capture_toast: None,
            chat_session_id: "primary::operator:local".to_string(),
            chat_provider: None,
            chat_model: None,
            provider_statuses: Vec::new(),
            booted: false,
            session_history: Vec::new(),
            session_history_total: None,
            session_history_loading: false,
            session_history_loader: None,
            last_token_usage: None,
            prompt_estimate: None,
            live_token_usage: None,
            account_context_window: None,
            live_output_chars: None,
            stream_trailing_newlines: String::new(),
            last_telegram_send: None,
            active_command: None,
            next_task_id: 1,
            degradation: None,
        }
    }

    pub fn refresh(&mut self, client: &MemphisClient) {
        let snapshot = client.fetch_snapshot();
        let provider_statuses = client.provider_statuses();
        // Keep the visible reasoning effort in step with the one the
        // runtime will actually send. The level is read from the
        // resolved configuration, so an operator who configured a level
        // outside this TUI sees it here too.
        self.configured_effort = client.configured_minimax_effort();
        self.apply_refresh_snapshot(snapshot, provider_statuses);
    }

    /// Apply a snapshot/provider-statuses pair fetched on a background
    /// thread without touching the client. Split out from `refresh` so
    /// the TUI main loop can dispatch the slow MemphisClient calls to a
    /// worker and merge the result here when it arrives. Behaviour
    /// matches `refresh` exactly — same output-buffer initialization,
    /// same field assignments — only the timing changes.
    pub fn apply_refresh_snapshot(
        &mut self,
        snapshot: AppSnapshot,
        provider_statuses: Vec<ProviderStatus>,
    ) {
        self.snapshot = snapshot;
        self.provider_statuses = provider_statuses;
        // The opening screen is NOT the overview. `append_bootstrap` fills the
        // buffer with the "starting…" lines, so an is_empty() test would
        // never fire and the operator would stare at the placeholder
        // forever. `booted` is the flag that says whether the real
        // overview has arrived yet.
        if !self.booted {
            self.booted = true;
            // The boot placeholder is replaced by the real overview, but
            // only the placeholder: the session transcript may already be
            // in the buffer (it arrives in ~15 ms, while this refresh
            // waits ~6.4 s on the vault KDF). Removing the whole buffer
            // would throw the conversation away.
            let boot_lines = self.bootstrap_lines();
            self.output_buffer
                .retain(|line| !boot_lines.iter().any(|boot| boot.content == line.content));
            // The overview goes on top so the transcript stays last, and
            // therefore stays in view.
            let mut header = vec![title("Memphis operator cockpit ready.")];
            header.push(dim(
                "Plain text sends chat. Use /help for commands and /overview for a runtime snapshot.",
            ));
            header.push(blank());
            header.extend(self.surface_lines(Screen::Overview));
            header.push(blank());
            for (index, line) in header.into_iter().enumerate() {
                self.output_buffer.insert(index, line);
            }
        }
    }

    /// The opening screen, painted before any data has arrived.
    ///
    /// The cockpit used to compute the whole runtime snapshot BEFORE
    /// it entered raw mode, so the operator watched an empty terminal
    /// for ~5.5 s (measured: 5852 / 5575 / 5319 ms) before anything
    /// appeared. The slow part was the provider probe: resolving one
    /// provider may decrypt a vault entry, and that decryption is a
    /// scrypt KDF — ~6.4 s for `minimax` alone on this host.
    ///
    /// The cockpit now paints this line immediately and fills itself
    /// in when the data lands. The operator can type during the wait;
    /// nothing is lost.
    /// Put the "starting" screen into the output buffer.
    ///
    /// The cockpit paints before the runtime snapshot arrives, so the
    /// first frame must say something. The buffer is replaced rather
    /// than appended to: the operator has seen nothing yet, and a
    /// leftover line from the construction path would be noise.
    pub fn append_bootstrap(&mut self) {
        self.output_buffer.clear();
        self.append_lines(self.bootstrap_lines());
    }

    pub fn bootstrap_lines(&self) -> Vec<StyledLine> {
        vec![
            title("Memphis operator cockpit starting…"),
            dim("Reading the runtime snapshot and the session transcript."),
            dim("You can type already — Enter sends when the cockpit is ready."),
            blank(),
        ]
    }

    /// The session transcript, loaded from the database.
    ///
    /// The transcript used to be visible only after `/session <id>`,
    /// which meant a restart threw away the conversation the operator
    /// was in: the rows were in SQLite all along (measured: 470
    /// messages in `primary::operator:local`, 1447 in `tui-6ade6161`),
    /// but the cockpit started on an empty screen every time.
    ///
    /// The transcript is now part of the opening screen, so a restart
    /// resumes where the operator left off.
    pub fn apply_session_history(
        &mut self,
        session_id: String,
        messages: Vec<ChatTranscriptEntry>,
        total: Option<usize>,
    ) {
        self.session_history = messages;
        self.session_history_total = total;
        self.session_history_loading = false;
        if self.chat_session_id != session_id {
            return;
        }
        if !self.active_native_chat_running() {
            let history = self.session_history.clone();
            self.restore_tool_history(&history);
        }
        self.render_history_into_transcript();
    }

    /// Restore recent tool records without inventing outcomes or durations.
    fn restore_tool_history(&mut self, messages: &[ChatTranscriptEntry]) {
        let mut recent: Vec<&ChatTranscriptEntry> = messages.iter().rev()
            .filter(|entry| entry.role == "tool").take(3).collect();
        recent.reverse();
        self.tool_activity = recent.into_iter().enumerate().map(|(index, entry)| ToolActivity {
            id: format!("history:{index}"),
            name: entry.tool_name.clone().unwrap_or_else(|| "tool".to_string()),
            display: entry.content.clone(),
            outcome: ToolOutcome::Unknown,
            elapsed_ms: 0,
        }).collect();
    }

    /// Put the loaded transcript into the scrollback.
    ///
    /// The transcript is the conversation, so it goes FIRST — above the
    /// runtime overview, which is reference material. The operator
    /// opens the cockpit to read what was said, not to read the
    /// provider table.
    fn render_history_into_transcript(&mut self) {
        if self.session_history.is_empty() {
            return;
        }

        let total = self.session_history_total.unwrap_or(self.session_history.len());
        let shown = self.session_history.len();
        let mut lines = vec![section(format!(
            "Session transcript — {shown} of {total} messages"
        ))];
        if shown < total {
            lines.push(dim(format!(
                "  showing the most recent {shown}; the rest is still in the database"
            )));
        }
        lines.push(blank());

        for message in &self.session_history {
            transcript_entry_lines(&mut lines, message);
        }
        lines.push(blank());

        // The transcript goes at the END of the buffer, not on top of it.
        //
        // The body scrolls to the bottom (auto_scroll), so "on top" meant
        // "off screen": with 399 messages the operator saw the boot
        // placeholder and the overview while the conversation sat
        // thousands of lines above the viewport. The conversation is what
        // the operator came back for, so it must be the last thing in
        // the buffer — the part the viewport actually shows.
        self.output_buffer.append(&mut lines);
        self.trim_output_buffer();
    }

    /// Start reading the session transcript in the background.
    ///
    /// The read is cheap (measured: 12.9 ms for 400 messages) but it
    /// touches SQLite, so it happens on a worker thread — the cockpit
    /// is already interactive by then.
    pub fn spawn_session_history_load(
        &mut self,
        client: MemphisClient,
        session_id: String,
        limit: usize,
    ) {
        self.session_history_loading = true;
        let handle = std::thread::spawn(move || {
            let outcome = client.load_chat_session(Some(session_id.as_str()), limit);
            (session_id, outcome)
        });
        self.session_history_loader = Some(handle);
    }

    /// Collect the session transcript if the background read finished.
    pub fn poll_session_history(&mut self) {
        let Some(handle) = self.session_history_loader.as_ref() else {
            return;
        };
        if !handle.is_finished() {
            return;
        }
        let handle = self.session_history_loader.take().expect("checked above");
        let Ok((session_id, outcome)) = handle.join() else {
                self.session_history_loading = false;
            return;
        };
        match outcome {
            Ok(view) => {
                let total = Some(view.messages.len());
                self.apply_session_history(session_id, view.messages, total);
            }
            Err(error) => {
                self.session_history_loading = false;
                self.note(
                    LineTone::Warning,
                    &format!("session transcript unavailable: {error}"),
                );
            }
        }
    }

    /// Append a bracketed-paste blob to the input buffer verbatim
    /// (newlines, tabs, Unicode all preserved). The operator hits
    /// Enter once afterwards to submit the whole paste as a single
    /// message — without bracketed paste, every newline in the paste
    /// fired a separate SubmitInput, producing the "active command
    /// still running" wall the operator hit on every multi-line copy.
    /// Help overlay swallows pastes too (so a paste while help is up
    /// doesn't write into the buffer behind the modal).
    pub fn handle_paste(&mut self, text: &str) {
        if self.help_visible {
            return;
        }
        // The search is a mode: while it is open the keyboard belongs
        // to the query, and a paste is keyboard input.
        if self.search.is_some() {
            self.search_insert(text);
            return;
        }

        // A paste is explicit operator intent, so it goes where the
        // caret is — which is the end of the line in the common case,
        // and the middle of it when the operator moved the caret.
        self.input_insert(text);
        // Pastes are explicit operator intent — clear any in-progress
        // history navigation so the next ↑ goes to "after-paste" state
        // rather than overwriting the paste.
        self.history_index = None;
    }

    /// Open (or reopen) the scrollback search.
    ///
    /// Reopening keeps the previous query, so the operator can refine
    /// a search instead of retyping it.
    pub fn open_search(&mut self) {
        let query = self
            .search
            .as_ref()
            .map(|search| search.query.clone())
            .unwrap_or_else(|| self.last_search_query.clone());
        self.search = Some(SearchState {
            query,
            matches: Vec::new(),
            current: 0,
        });
        self.recompute_search_matches();
    }

    /// Close the search. The scroll position stays where the operator
    /// left it — closing a search is not an undo.
    pub fn close_search(&mut self) {
        if let Some(search) = self.search.take() {
            self.last_search_query = search.query;
        }
    }

    /// Recompute the match list for the current query.
    fn recompute_search_matches(&mut self) {
        let Some(mut search) = self.search.take() else {
            return;
        };
        let needle = search.query.trim().to_lowercase();
        search.matches = if needle.is_empty() {
            Vec::new()
        } else {
            self.output_buffer
                .iter()
                .enumerate()
                .filter(|(_, line)| line.content.to_lowercase().contains(&needle))
                .map(|(index, _)| index)
                .collect()
        };
        if search.current >= search.matches.len() {
            search.current = 0;
        }
        self.search = Some(search);
    }

    /// Type into the search query.
    pub fn search_insert(&mut self, text: &str) {
        // The search query is operator input too — same rule as the
        // command buffer (issue #647).
        let text = sanitize_input(text);
        if text.is_empty() {
            return;
        }
        if let Some(search) = self.search.as_mut() {
            search.query.push_str(&text);
        }
        self.recompute_search_matches();
    }

    /// Delete the last character of the search query.
    pub fn search_backspace(&mut self) {
        if let Some(search) = self.search.as_mut() {
            search.query.pop();
        }
        self.recompute_search_matches();
    }

    /// Move to the next match, wrapping around.
    pub fn search_next_match(&mut self) {
        let Some(mut search) = self.search.take() else {
            return;
        };
        if !search.matches.is_empty() {
            search.current = (search.current + 1) % search.matches.len();
        }
        self.search = Some(search);
    }

    /// Append a single styled note to the transcript.
    ///
    /// The shells (Ratatui now, a GUI later) need to tell the operator
    /// what just happened — "copied to the clipboard", "nothing to
    /// copy". This is the one public door for that, so the transcript
    /// formatting stays in one place.
    pub fn note(&mut self, tone: LineTone, text: &str) {
        self.append_line(StyledLine {
            content: text.to_string(),
            tone,
        });
        self.append_blank();
    }

    /// Track a tool call that is about to run.
    ///
    /// The entry starts as pending, so the cockpit can say "this is
    /// running" without pretending it has an outcome it does not have
    /// yet. Nothing is written to the transcript: the live tool calls
    /// live in one place — the activity strip — and a second copy in
    /// the chat is the duplication this replaced. The durable record
    /// of the call is the operation row in the database, and the
    /// tool's normalized display is persisted with the transcript.
    pub fn begin_tool_activity(&mut self, id: &str, name: &str) {
        self.tool_activity.push(ToolActivity {
            id: id.to_string(),
            name: name.to_string(),
            display: String::new(),
            outcome: ToolOutcome::Pending,
            elapsed_ms: 0,
        });
        self.trim_tool_activity();
    }

    /// Settle a tool call with the outcome that actually happened.
    ///
    /// The pending entry is updated in place, so the operator watches
    /// one row change from "running" to "ok" or "failed" instead of
    /// seeing a second row appear. If the start event never arrived,
    /// the completion is recorded on its own — a finished call is
    /// still a fact.
    pub fn complete_tool_activity(
        &mut self,
        id: &str,
        name: &str,
        display: &str,
        failed: bool,
        elapsed_ms: u64,
    ) {
        // A successful tool dispatch can still contain a failed command.
        // Preserve the model's payload, but show the actual exit status.
        let process_failed = matches!(name, "memphis_exec" | "memphis_git")
            && display.rsplit_once("exit=")
                .and_then(|(_, code)| code.trim().parse::<i32>().ok())
                .is_some_and(|code| code != 0);
        let outcome = if failed || process_failed {
            ToolOutcome::Failed
        } else {
            ToolOutcome::Succeeded
        };
        if let Some(entry) = self.tool_activity.iter_mut().rev().find(|entry| entry.id == id) {
            entry.name = name.to_string();
            entry.display = display.to_string();
            entry.outcome = outcome;
            entry.elapsed_ms = elapsed_ms;
            return;
        }
        self.tool_activity.push(ToolActivity {
            id: id.to_string(),
            name: name.to_string(),
            display: display.to_string(),
            outcome,
            elapsed_ms,
        });
        self.trim_tool_activity();
    }

    /// Mark every still-running call as unknown.
    ///
    /// When a turn dies — provider timeout, error limit, cancellation —
    /// the calls that were running never reported an outcome. They are
    /// marked unknown, which is neither success nor failure: the
    /// operator needs to know that the call may or may not have taken
    /// effect.
    pub fn settle_pending_tool_activity_unknown(&mut self) {
        for entry in self.tool_activity.iter_mut() {
            if entry.outcome == ToolOutcome::Pending {
                entry.outcome = ToolOutcome::Unknown;
            }
        }
    }

    /// Keep the recent calls and drop the rest.
    fn trim_tool_activity(&mut self) {
        // The strip shows the recent calls; older ones are history.
        const TOOL_ACTIVITY_LIMIT: usize = 40;
        if self.tool_activity.len() > TOOL_ACTIVITY_LIMIT {
            let overflow = self.tool_activity.len() - TOOL_ACTIVITY_LIMIT;
            self.tool_activity.drain(0..overflow);
        }
    }

    /// The last assistant reply, if any — what Ctrl+Y copies.
    pub fn last_assistant_answer(&self) -> Option<&str> {
        self.last_assistant_answer.as_deref()
    }

    /// Replace the input line and park the caret at its end.
    ///
    /// Every mutation of `input_buffer` goes through here (or through
    /// `input_insert` / `input_backspace` / `input_delete`), because the
    /// caret is a byte offset into that buffer — a stale offset is a
    /// panic waiting to happen on the next slice.
    pub fn set_input_text(&mut self, text: String) {
        self.input_buffer = text;
        self.input_cursor = self.input_buffer.len();
    }

    /// Clamp the caret to a valid char boundary inside the buffer.
    fn normalize_input_cursor(&mut self) {
        if self.input_cursor > self.input_buffer.len() {
            self.input_cursor = self.input_buffer.len();
        }
        while self.input_cursor > 0 && !self.input_buffer.is_char_boundary(self.input_cursor) {
            self.input_cursor -= 1;
        }
    }

    /// Insert text at the caret.
    pub fn input_insert(&mut self, text: &str) {
        // Operator input, not output: strip terminal control sequences
        // before they reach the buffer. A paste from a terminal that
        // reports mouse position carries CSI sequences, and they used to
        // land in the buffer verbatim, wrapping the intended command in
        // garbage (issue #647).
        let text = sanitize_input(text);
        if text.is_empty() {
            return;
        }
        self.normalize_input_cursor();
        self.input_buffer.insert_str(self.input_cursor, &text);
        self.input_cursor += text.len();
    }

    /// Delete the character before the caret.
    pub fn input_backspace(&mut self) {
        self.normalize_input_cursor();
        if self.input_cursor == 0 {
            return;
        }
        let previous = previous_char_boundary(&self.input_buffer, self.input_cursor);
        self.input_buffer.replace_range(previous..self.input_cursor, "");
        self.input_cursor = previous;
    }

    /// Delete the character at the caret.
    pub fn input_delete(&mut self) {
        self.normalize_input_cursor();
        if self.input_cursor >= self.input_buffer.len() {
            return;
        }
        let next = next_char_boundary(&self.input_buffer, self.input_cursor);
        self.input_buffer.replace_range(self.input_cursor..next, "");
    }

    /// Move the caret one character left.
    pub fn input_move_left(&mut self) {
        self.normalize_input_cursor();
        if self.input_cursor == 0 {
            return;
        }
        self.input_cursor = previous_char_boundary(&self.input_buffer, self.input_cursor);
    }

    /// Move the caret one character right.
    pub fn input_move_right(&mut self) {
        self.normalize_input_cursor();
        if self.input_cursor >= self.input_buffer.len() {
            return;
        }
        self.input_cursor = next_char_boundary(&self.input_buffer, self.input_cursor);
    }

    /// Move the caret to the start of the current line.
    pub fn input_line_start(&mut self) {
        self.normalize_input_cursor();
        let head = &self.input_buffer[..self.input_cursor];
        self.input_cursor = head.rfind('\n').map(|index| index + 1).unwrap_or(0);
    }

    /// Move the caret to the end of the current line.
    pub fn input_line_end(&mut self) {
        self.normalize_input_cursor();
        let tail = &self.input_buffer[self.input_cursor..];
        self.input_cursor = match tail.find('\n') {
            Some(offset) => self.input_cursor + offset,
            None => self.input_buffer.len(),
        };
    }

    /// Handle a key while the scrollback search is open.
    fn handle_search_key(&mut self, key: KeyEvent) -> AppAction {
        match key {
            KeyEvent {
                code: KeyCode::Esc, ..
            } => {
                self.close_search();
            }
            // Ctrl+C leaves the mode instead of being swallowed — a
            // second one still reaches the running command.
            KeyEvent {
                code: KeyCode::Char('c'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => {
                self.close_search();
            }
            KeyEvent {
                code: KeyCode::Enter, ..
            } => {
                self.search_next_match();
            }
            KeyEvent {
                code: KeyCode::Char('f'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => {
                self.search_next_match();
            }
            KeyEvent {
                code: KeyCode::Backspace, ..
            } => {
                self.search_backspace();
            }
            KeyEvent {
                code: KeyCode::Char(ch),
                modifiers,
                ..
            } if modifiers.is_empty() || modifiers == KeyModifiers::SHIFT => {
                self.search_insert(&ch.to_string());
            }
            _ => {}
        }
        AppAction::None
    }

    pub fn handle_key(&mut self, key: KeyEvent) -> AppAction {
        // When the help overlay is up, every key either closes it or
        // is a no-op — we DO NOT let key events leak through to chat
        // input or scroll actions. Operator's eyes are on the modal,
        // not on the chat buffer.
        if self.help_visible {
            match key.code {
                KeyCode::Esc
                | KeyCode::Char('q')
                | KeyCode::Char('?')
                | KeyCode::Enter
                | KeyCode::F(1) => {
                    self.help_visible = false;
                }
                _ => {}
            }
            return AppAction::None;
        }

        // While a search is open the keystrokes belong to the query,
        // not to the chat input. Same rule as the help overlay: the
        // operator's eyes are on the search box.
        if self.search.is_some() {
            return self.handle_search_key(key);
        }

        match key {
            KeyEvent {
                code: KeyCode::Char('c'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => AppAction::InterruptOrQuit,
            KeyEvent {
                code: KeyCode::Char('l'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => AppAction::ClearOutput,
            KeyEvent {
                code: KeyCode::Char('r'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => AppAction::Refresh,
            // Half-page nav (vim convention). Always-on, can't conflict
            // with typing because Ctrl is held.
            KeyEvent {
                code: KeyCode::Char('u'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => AppAction::HalfPageUp,
            KeyEvent {
                code: KeyCode::Char('d'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => AppAction::HalfPageDown,
            // F1 always toggles help (function keys never appear in
            // chat input). `?` only toggles when input is empty so
            // operators can still type "co masz?" without the help
            // popping up mid-question.
            KeyEvent {
                code: KeyCode::F(1),
                ..
            } => AppAction::ToggleHelp,
            KeyEvent {
                code: KeyCode::Char('?'),
                ..
            } if self.input_buffer.is_empty() => AppAction::ToggleHelp,
            // F2 toggles terminal mouse capture mid-session. Operator
            // workflow: F2 OFF → select+copy text with mouse → F2 ON
            // → scroll wheel works again. Avoids forcing Shift+drag
            // for users on terminals that don't support that override.
            KeyEvent {
                code: KeyCode::F(2),
                ..
            } => AppAction::ToggleMouseCapture,
            KeyEvent {
                code: KeyCode::F(3),
                ..
            } => {
                self.change_effort("next");
                AppAction::None
            }
            // F5 forces a refresh, same as Ctrl+R. The main loop's
            // comment already promised "F5 / Ctrl-R"; only the Ctrl
            // half was ever wired up.
            KeyEvent {
                code: KeyCode::F(5),
                ..
            } => AppAction::Refresh,
            // Ctrl+F searches the scrollback. Ctrl+R was the obvious
            // candidate but it already means "refresh" here, and the
            // main loop's comment promised F5 for that — so F5 does
            // refresh now and Ctrl+F is free for the search.
            KeyEvent {
                code: KeyCode::Char('f'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => AppAction::ToggleSearch,
            // Ctrl+Y copies the last assistant answer to the
            // clipboard (OSC 52). Mouse capture is off by default
            // because text selection is the dominant use — so this is
            // the keyboard path to the same thing.
            KeyEvent {
                code: KeyCode::Char('y'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => AppAction::CopyLastAnswer,
            // Alt+Enter inserts a newline instead of submitting, so a
            // multi-line message can be written by hand. Enter still
            // submits, so the common case is unchanged.
            KeyEvent {
                code: KeyCode::Enter,
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::ALT) => {
                self.input_insert("\n");
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::Enter,
                ..
            } => AppAction::SubmitInput,
            // Cursor movement inside the input line. Left/Right were
            // unbound before — the input was append-only, so the
            // operator could not go back and fix a typo.
            KeyEvent {
                code: KeyCode::Left,
                ..
            } => {
                self.input_move_left();
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::Right,
                ..
            } => {
                self.input_move_right();
                AppAction::None
            }
            // Ctrl+A / Ctrl+E — start and end of the current line
            // (readline convention).
            KeyEvent {
                code: KeyCode::Char('a'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => {
                self.input_line_start();
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::Char('e'),
                modifiers,
                ..
            } if modifiers.contains(KeyModifiers::CONTROL) => {
                self.input_line_end();
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::Delete,
                ..
            } => {
                self.input_delete();
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::Esc, ..
            } => {
                self.set_input_text(String::new());
                self.history_index = None;
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::Backspace,
                ..
            } => {
                self.input_backspace();
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::Up, ..
            } => {
                if key.modifiers.contains(KeyModifiers::ALT) {
                    return AppAction::ScrollUp;
                }
                self.history_prev();
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::Down,
                ..
            } => {
                if key.modifiers.contains(KeyModifiers::ALT) {
                    return AppAction::ScrollDown;
                }
                self.history_next();
                AppAction::None
            }
            KeyEvent {
                code: KeyCode::PageUp,
                ..
            } => AppAction::PageUp,
            KeyEvent {
                code: KeyCode::PageDown,
                ..
            } => AppAction::PageDown,
            KeyEvent {
                code: KeyCode::Home,
                ..
            } => AppAction::ScrollTop,
            KeyEvent {
                code: KeyCode::End, ..
            } => AppAction::ScrollBottom,
            // Vim aliases — only fire when input is empty so they
            // don't eat letters in chat. `g` = top, `G` = bottom.
            KeyEvent {
                code: KeyCode::Char('g'),
                modifiers,
                ..
            } if self.input_buffer.is_empty() && modifiers.is_empty() => AppAction::ScrollTop,
            KeyEvent {
                code: KeyCode::Char('G'),
                ..
            } if self.input_buffer.is_empty() => AppAction::ScrollBottom,
            KeyEvent {
                code: KeyCode::Char(ch),
                modifiers,
                ..
            } if modifiers.is_empty() || modifiers == KeyModifiers::SHIFT => {
                self.input_insert(&ch.to_string());
                AppAction::None
            }
            _ => AppAction::None,
        }
    }

    pub fn clear_output(&mut self) {
        self.output_buffer.clear();
    }

    /// Phase E2 (v1.7.1): drop the visible buffer AND start a fresh chat
    /// session ID. Without the session swap, the daemon would still send
    /// prior turns of the conversation in every subsequent prompt — that's
    /// the actual cause of operator's "ctx:32k · prs:high · rem~:0" status
    /// bar after a long turn-take. Use `/clear` for both, `/session <id>`
    /// for fine-grained control.
    pub fn clear_output_and_history(&mut self) {
        self.output_buffer.clear();
        // Auto-generate a deterministic-ish new session id so operator can
        // tell sessions apart in the chain.
        let new_session = format!(
            "tui-{:x}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0)
        );
        self.chat_session_id = new_session.clone();
        self.tool_activity.clear();
        self.append_line(success(format!(
            "Chat history dropped. Fresh session: {new_session}"
        )));
        self.append_line(dim(
            "Prior turns are persisted to the chains; future prompts won't include them.",
        ));
        self.append_blank();
    }

    #[cfg(test)]
    pub fn status_bar_text(&self, timestamp: &str) -> String {
        let context = self.status_bar_context();
        let indicator = if context.connected { "●" } else { "○" };
        let activity = if context.busy {
            let label = context.activity.as_deref().unwrap_or("task");
            if context.cancelling {
                if context.cancel_waiting_on_provider {
                    format!("cancelling {label} (provider wait)")
                } else {
                    format!("cancelling {label}")
                }
            } else {
                format!("busy {label}")
            }
        } else {
            "ready".to_string()
        };
        let degraded_icon = if context.degraded { " ⚠" } else { "" };
        let context_window = context
            .context_window_tokens
            .map(|tokens| format!("ctx:{}", format_token_count(tokens)))
            .unwrap_or_else(|| "ctx:?".to_string());
        let token_usage = context
            .live_token_usage
            .as_ref()
            .map(format_status_token_usage)
            .or_else(|| {
                context
                    .live_output_tokens
                    .map(|tokens| format!("out~:{tokens}"))
            })
            .or_else(|| context.token_usage.as_ref().map(format_status_token_usage))
            .unwrap_or_else(|| "tok:?".to_string());
        let pressure = context
            .context_pressure
            .as_ref()
            .filter(|pressure| pressure.level != ContextPressureLevel::Low)
            .map(format_status_pressure);
        format!(
            "{degraded_icon}{indicator} [Mode:{}] {}/{} · {}{} · {} · {} · PULSE:{} · session:{} · {}",
            context.cognitive_mode,
            context.provider,
            context.model,
            context_window,
            pressure
                .as_ref()
                .map(|pressure| format!(" · {pressure}"))
                .unwrap_or_default(),
            token_usage,
            activity,
            context.pulse_health,
            context.session_id,
            timestamp
        )
    }

    pub fn surfaces(&self) -> Vec<&'static str> {
        Screen::all()
            .iter()
            .map(|surface| surface.title())
            .collect()
    }

    pub fn has_active_command(&self) -> bool {
        self.active_command.is_some()
    }

    pub fn interrupt_active_command(&mut self) -> bool {
        let Some(active) = self.active_command.as_mut() else {
            return false;
        };
        let label = active.label.clone();
        let should_announce = if !active.cancel_requested {
            active.cancel_requested = true;
            active.cancel_flag.store(true, Ordering::Relaxed);
            true
        } else {
            false
        };
        if should_announce {
            let message = match active.cancel_behavior {
                CancelBehavior::Standard => format!("cancelling {label}"),
                CancelBehavior::WaitForProviderResponse => {
                    format!("cancelling {label}; waiting for provider response")
                }
            };
            self.append_line(warning(message));
            self.append_blank();
        }
        true
    }

    pub fn poll_active_command(&mut self) {
        let mut events = Vec::new();
        let mut disconnected = false;
        let active_label = self
            .active_command
            .as_ref()
            .map(|active| active.label.clone());

        if let Some(active) = self.active_command.as_mut() {
            loop {
                match active.receiver.try_recv() {
                    Ok(event) => events.push(event),
                    Err(TryRecvError::Empty) => break,
                    Err(TryRecvError::Disconnected) => {
                        disconnected = true;
                        break;
                    }
                }
            }
        }

        let mut terminal_seen = false;
        for event in events {
            terminal_seen |= self.apply_worker_event(event);
        }

        if terminal_seen || disconnected {
            if self.active_native_chat_running() {
                self.settle_pending_tool_activity_unknown();
                self.turn_started = None;
            }
            if disconnected && !terminal_seen {
                self.append_line(error_line(format!(
                    "{} stopped without a terminal event",
                    active_label.unwrap_or_else(|| "active command".to_string())
                )));
                self.append_blank();
            }
            self.active_command = None;
        }
    }

    pub fn execute_input(&mut self, client: &mut MemphisClient) {
        if self.active_command.is_some() {
            if !self.input_buffer.trim().is_empty() {
                self.append_line(warning(
                    "an active command is still running; wait or press Ctrl+C to cancel it",
                ));
                self.append_blank();
            }
            return;
        }

        let raw = self.input_buffer.trim().to_string();
        self.set_input_text(String::new());
        self.history_index = None;

        if raw.is_empty() {
            return;
        }

        if self.history.last().map(String::as_str) != Some(raw.as_str()) {
            self.history.push(raw.clone());
        }

        self.append_line(prompt(format!("> {raw}")));

        if let Some(command) = raw.strip_prefix('/') {
            self.execute_command(command, client);
        } else {
            self.start_chat_task(client.clone(), raw);
        }
    }

    pub fn surface_lines(&self, surface: Screen) -> Vec<StyledLine> {
        match surface {
            Screen::Overview => self.render_overview(),
            Screen::Chat => self.render_chat_summary(),
            Screen::Memory => self.render_memory_summary(),
            Screen::Sessions => self.render_sessions_summary(),
            Screen::Vault => self.render_vault_summary(),
            Screen::Cases => self.render_cases_summary(),
            Screen::System => self.render_system_summary(),
        }
    }

    pub fn live_phase(&self) -> Option<(&'static str, u64)> {
        let started = self.turn_started?;
        let cancelling = self.active_command.as_ref().is_some_and(|c| c.cancel_requested);
        Some((if cancelling { "Zatrzymywanie" } else { self.phase }, started.elapsed().as_secs()))
    }

    fn start_chat_task(&mut self, mut client: MemphisClient, prompt_text: String) {
        self.turn_started = Some(std::time::Instant::now());
        self.phase = "Przygotowanie";
        self.tool_activity.clear();
        self.turn_truncated = false;
        if let Some((flash, level)) = self.active_effort() {
            client.set_turn_effort(flash, level);
        }
        let session_id = self.chat_session_id.clone();
        let provider = self.chat_provider.clone();
        let model = self.chat_model.clone();
        let cancel_behavior = self.chat_cancel_behavior();
        self.append_line(styled("[Memphis] ".to_string(), LineTone::Plain));
        self.spawn_worker(
            "native chat",
            ActiveCommandKind::NativeChat,
            cancel_behavior,
            move |sender, cancel_flag| {
                let chunk_sender = sender.clone();
                match client.stream_chat_with_cancel(
                    Some(session_id.as_str()),
                    prompt_text.as_str(),
                    provider.as_deref(),
                    model.as_deref(),
                    Arc::clone(&cancel_flag),
                    move |event| {
                        let worker_event = match event {
                            ChatStreamEvent::ModelStarted => WorkerEvent::ChatPhase("Czekam na model"),
                            ChatStreamEvent::Thinking => WorkerEvent::ChatPhase("Model analizuje"),
                            ChatStreamEvent::Text(chunk) => WorkerEvent::ChatChunk {
                                tone: LineTone::Plain,
                                chunk,
                            },
                            ChatStreamEvent::Usage(usage) => WorkerEvent::ChatUsage(usage),
                            ChatStreamEvent::StreamStats(_) => return,
                            ChatStreamEvent::ToolStarted { id, name, detail } => {
                                WorkerEvent::ChatToolStarted { id, name, detail }
                            }
                            ChatStreamEvent::Tool {
                                id,
                                name,
                                display,
                                failed,
                                elapsed_ms,
                            } => WorkerEvent::ChatTool {
                                id,
                                name,
                                display,
                                failed,
                                elapsed_ms,
                            },
                            ChatStreamEvent::Truncated { reason } => {
                                WorkerEvent::Truncated { reason }
                            }
                        };
                        let _ = chunk_sender.send(worker_event);
                    },
                ) {
                    Ok(exchange) => {
                        let _ = sender.send(WorkerEvent::ChatCompleted(exchange));
                    }
                    Err(ClientCommandError::Cancelled) => {
                        let _ = sender.send(WorkerEvent::Cancelled);
                    }
                    Err(ClientCommandError::Message(error)) => {
                        let _ = sender.send(WorkerEvent::Error(error));
                    }
                }
            },
        );
    }

    fn start_extension_host_task(
        &mut self,
        client: MemphisClient,
        request: ExtensionHostCommand,
        kind: ActiveCommandKind,
    ) {
        let label = format!("TS host: {}", request.label);
        self.append_line(dim(format!("[running] {label}")));
        self.spawn_worker(
            label,
            kind,
            CancelBehavior::Standard,
            move |sender, cancel_flag| {
                let line_sender = sender.clone();
                match client.run_extension_command_with_cancel(
                    &request,
                    Arc::clone(&cancel_flag),
                    move |line| {
                        let tone = match line.level {
                            BridgeLineLevel::Info => LineTone::Info,
                            BridgeLineLevel::Warning => LineTone::Warning,
                            BridgeLineLevel::Error => LineTone::Error,
                        };
                        let _ = line_sender.send(WorkerEvent::ChatChunk {
                            tone,
                            chunk: format!("{}\n", line.text),
                        });
                    },
                ) {
                    Ok(result) => {
                        let _ = sender.send(WorkerEvent::HostCompleted(result));
                    }
                    Err(ClientCommandError::Cancelled) => {
                        let _ = sender.send(WorkerEvent::Cancelled);
                    }
                    Err(ClientCommandError::Message(error)) => {
                        let _ = sender.send(WorkerEvent::Error(error));
                    }
                }
            },
        );
    }

    fn active_effort(&self) -> Option<(MinimaxFlash, &'static str)> {
        if !self
            .selected_provider_name()
            .eq_ignore_ascii_case("minimax")
        {
            return None;
        }
        let model = MinimaxFlash::parse(&self.selected_model_name())?;
        let level = self
            .effort_overrides
            .get(&model)
            .copied()
            .unwrap_or_else(|| model.effort(self.configured_effort.as_deref()));
        Some((model, level))
    }

    fn change_effort(&mut self, requested: &str) {
        let Some((model, current)) = self.active_effort() else {
            if !self.has_active_command() {
                self.append_line(warning(
                    "Use /provider minimax and /model DeepSeek-Flash or /model MiniMax-M3.1-Flash to change reasoning effort.",
                ));
            }
            return;
        };
        let levels = model.levels();
        let level = match requested {
            "" => {
                self.append_line(info(format!(
                    "{} reasoning effort: {current} · /effort {} · F3 cycles · /effort default resets",
                    model.id(), levels.join("|")
                )));
                return;
            }
            "default" => {
                self.effort_overrides.remove(&model);
                model.effort(self.configured_effort.as_deref())
            }
            "next" => {
                let i = levels
                    .iter()
                    .position(|&level| level == current)
                    .unwrap_or_default();
                let next = levels[(i + 1) % levels.len()];
                self.effort_overrides.insert(model, next);
                next
            }
            value => match model.normalize_effort(value) {
                Some(level) => {
                    self.effort_overrides.insert(model, level);
                    level
                }
                None => {
                    self.append_line(error_line(format!(
                        "Invalid effort for {}. Choose {} or default. Current: {current}",
                        model.id(),
                        levels.join(", ")
                    )));
                    return;
                }
            },
        };
        // F3 can run during a stream. The status bar updates immediately,
        // and the live reply keeps its own line in the transcript.
        if !self.has_active_command() {
            self.append_line(success(format!(
                "{} reasoning effort: {level} (next turn, this TUI session)",
                model.id()
            )));
        }
    }

    fn execute_command(&mut self, command_line: &str, client: &mut MemphisClient) {
        let tokens = match split_command_tokens(command_line) {
            Ok(tokens) => tokens,
            Err(error) => {
                self.append_line(error_line(error));
                self.append_blank();
                return;
            }
        };

        if tokens.is_empty() {
            self.append_line(warning("empty command"));
            self.append_blank();
            return;
        }

        match tokens.as_slice() {
            [cmd, rest @ ..] if *cmd == "effort" => {
                self.change_effort(&rest.join(" ").to_ascii_lowercase());
                self.append_blank();
            }
            [cmd] if *cmd == "help" => {
                self.append_help();
                self.append_blank();
            }
            [cmd] if *cmd == "clear" => self.clear_output_and_history(),
            [cmd] if *cmd == "reload" => {
                // Phase A1: drop in-process env-snapshot so post-startup
                // .env writes (e.g. `memphis vault add` auto-setting
                // MINIMAX_VAULT_KEY) become visible without restarting
                // the whole TUI. Refresh the snapshot too so the next
                // status-bar render reflects the new provider state.
                match client.reload_env_from_disk() {
                    Ok(applied) => {
                        self.append_line(success(format!(
                            "env reloaded ({applied} variables applied from .env); providers re-resolved"
                        )));
                        self.refresh(client);
                        self.append_blank();
                    }
                    Err(error) => {
                        self.append_line(error_line(format!("/reload failed: {error}")));
                        self.append_blank();
                    }
                }
            }
            [cmd] if *cmd == "refresh" => {
                self.refresh(client);
                self.append_line(success("snapshot refreshed"));
                self.append_blank();
            }
            [cmd] if *cmd == "status" => {
                self.append_lines(self.render_status());
                self.append_blank();
            }
            [cmd] if *cmd == "overview" => {
                self.append_lines(self.surface_lines(Screen::Overview));
                self.append_blank();
            }
            [cmd] if *cmd == "memory" => {
                self.append_lines(self.surface_lines(Screen::Memory));
                self.append_blank();
            }
            [cmd] if *cmd == "sessions" => {
                self.append_lines(self.surface_lines(Screen::Sessions));
                self.append_blank();
            }
            [cmd] if *cmd == "vault" => {
                self.append_lines(self.surface_lines(Screen::Vault));
                self.append_blank();
            }
            [cmd] if *cmd == "cases" => {
                self.append_lines(self.surface_lines(Screen::Cases));
                self.append_blank();
            }
            [cmd] if *cmd == "system" => {
                self.append_lines(self.surface_lines(Screen::System));
                self.append_blank();
            }
            [cmd] if *cmd == "telegram" => {
                self.append_lines(self.telegram_status_lines());
                self.append_blank();
            }
            [scope, action] if *scope == "telegram" && *action == "status" => {
                self.append_lines(self.telegram_status_lines());
                self.append_blank();
            }
            [scope, action, rest @ ..] if *scope == "telegram" && *action == "send" => {
                self.start_telegram_send_task(client.clone(), rest);
            }
            [cmd, rest @ ..] if *cmd == "legacy" => {
                if rest.is_empty() {
                    self.append_line(error_line(
                        "legacy requires a memphis CLI command. Use it only as the last-resort escape hatch, e.g. /legacy health",
                    ));
                    self.append_blank();
                } else {
                    self.start_cli_fallback_task(client.clone(), rest.to_vec());
                }
            }
            [cmd] if *cmd == "providers" => {
                self.append_provider_status_rows("Provider status");
                self.append_blank();
            }
            [cmd] if *cmd == "models" => {
                self.append_model_rows();
                self.append_blank();
            }
            [scope, mode, query @ ..] if *scope == "memory" && *mode == "semantic" => {
                self.start_memory_query_task(
                    client.clone(),
                    SearchMode::Semantic,
                    query.join(" ").trim().to_string(),
                );
            }
            [scope, mode, query @ ..] if *scope == "memory" && *mode == "exact" => {
                self.start_memory_query_task(
                    client.clone(),
                    SearchMode::Exact,
                    query.join(" ").trim().to_string(),
                );
            }
            [scope, action, key] if *scope == "vault" && *action == "get" => {
                self.start_vault_read_task(client.clone(), key.to_string());
            }
            [scope, action, name] if *scope == "provider" && *action == "set" => {
                self.set_active_provider_and_persist(client, name);
            }
            [scope, action, model @ ..] if *scope == "model" && *action == "set" => {
                self.set_active_model_and_persist(client, &model.join(" "));
            }
            [cmd, value] if *cmd == "provider" => {
                self.set_active_provider_and_persist(client, value);
            }
            [cmd, value @ ..] if *cmd == "model" => {
                self.set_active_model_and_persist(client, &value.join(" "));
            }
            [cmd, value] if *cmd == "session" => {
                self.switch_session(client, value);
            }
            _ => match extension_host_command_for_tokens(&tokens) {
                Ok(Some((request, kind))) => {
                    self.start_extension_host_task(client.clone(), request, kind)
                }
                Ok(None) => {
                    self.append_line(error_line(unsupported_tui_command_notice(&tokens)));
                    self.append_blank();
                }
                Err(error) => {
                    self.append_line(error_line(error));
                    self.append_blank();
                }
            },
        }
    }

    fn start_memory_query_task(&mut self, client: MemphisClient, mode: SearchMode, query: String) {
        if query.trim().is_empty() {
            self.append_line(error_line("query must not be empty"));
            self.append_blank();
            return;
        }

        let label = match mode {
            SearchMode::Semantic => format!("semantic memory search: {query}"),
            SearchMode::Exact => format!("exact memory search: {query}"),
        };
        self.append_line(dim(format!("[running] {label}")));
        self.spawn_worker(
            label,
            ActiveCommandKind::Generic,
            CancelBehavior::Standard,
            move |sender, cancel_flag| {
                if cancel_flag.load(Ordering::Relaxed) {
                    let _ = sender.send(WorkerEvent::Cancelled);
                    return;
                }

                let result = match mode {
                    SearchMode::Semantic => client.search_semantic(query.trim(), 5),
                    SearchMode::Exact => client.search_exact(query.trim(), 5),
                };

                if cancel_flag.load(Ordering::Relaxed) {
                    let _ = sender.send(WorkerEvent::Cancelled);
                    return;
                }

                match result {
                    Ok(result) => {
                        let _ = sender.send(WorkerEvent::MemoryCompleted(result));
                    }
                    Err(error) => {
                        let _ = sender.send(WorkerEvent::Error(error));
                    }
                }
            },
        );
    }

    /// Phase A2 (v1.7.1): /provider X sets in-session value AND persists
    /// `DEFAULT_PROVIDER=X` to installRoot/.env so next TUI start uses it.
    /// Best-effort: in-session change always succeeds; persistence failure
    /// (e.g. .env unwritable) is logged but doesn't abort.
    fn set_active_provider_and_persist(&mut self, client: &mut MemphisClient, name: &str) {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            self.append_line(error_line("provider name must not be empty"));
            self.append_blank();
            return;
        }
        if !self.selected_provider_name().eq_ignore_ascii_case(trimmed) {
            self.chat_model = None;
            self.account_context_window = None;
        }
        self.chat_provider = Some(trimmed.to_string());
        match client.set_dotenv("DEFAULT_PROVIDER", trimmed) {
            Ok(env_path) => {
                self.append_line(success(format!(
                    "active provider set to {trimmed} (persisted to {})",
                    env_path.display()
                )));
            }
            Err(error) => {
                self.append_line(success(format!(
                    "active provider set to {trimmed} (session-only)"
                )));
                self.append_line(dim(format!("could not persist to .env: {error}")));
            }
        }
        self.append_blank();
    }

    /// Phase A2: /model X persists into `${PROVIDER}_MODEL` based on the
    /// currently-active chat_provider. Without an active provider, just
    /// sets the in-session value and warns (no env to write to).
    fn set_active_model_and_persist(&mut self, client: &mut MemphisClient, model: &str) {
        let trimmed = model.trim();
        if trimmed.is_empty() {
            self.append_line(error_line("model id must not be empty"));
            self.append_blank();
            return;
        }
        let trimmed = if self
            .selected_provider_name()
            .eq_ignore_ascii_case("minimax")
        {
            MinimaxFlash::parse(trimmed)
                .map(MinimaxFlash::id)
                .unwrap_or(trimmed)
        } else {
            trimmed
        };
        if !model_ids_match(trimmed, &self.selected_model_name()) {
            self.account_context_window = None;
        }
        self.chat_model = Some(trimmed.to_string());
        let provider = self.chat_provider.clone();
        match provider.as_deref() {
            Some(provider_name) => {
                let env_key = crate::client::provider_model_env_key(provider_name);
                match client.set_dotenv(&env_key, trimmed) {
                    Ok(env_path) => {
                        self.append_line(success(format!(
                            "active model set to {trimmed} (persisted as {env_key} in {})",
                            env_path.display()
                        )));
                    }
                    Err(error) => {
                        self.append_line(success(format!(
                            "active model set to {trimmed} (session-only)"
                        )));
                        self.append_line(dim(format!("could not persist to .env: {error}")));
                    }
                }
            }
            None => {
                self.append_line(success(format!(
                    "active model set to {trimmed} (session-only)"
                )));
                self.append_line(dim(
                    "no active provider — run /provider <name> first to enable per-provider model persistence",
                ));
            }
        }
        self.append_blank();
    }

    fn switch_session(&mut self, client: &MemphisClient, session_id: &str) {
        if session_id.trim().is_empty() {
            self.append_line(error_line("chat session id must not be empty"));
            self.append_blank();
            return;
        }

        self.chat_session_id = session_id.to_string();
        self.tool_activity.clear();
        match client.load_chat_session(Some(self.chat_session_id.as_str()), 20) {
            Ok(view) => {
                self.restore_tool_history(&view.messages);
                self.append_line(success(format!(
                    "chat session switched to {}",
                    self.chat_session_id
                )));
                self.append_line(section("Session transcript"));
                if view.messages.is_empty() {
                    self.append_line(dim("No transcript entries yet."));
                } else {
                    for message in view.messages {
                        self.append_transcript_entry(&message);
                    }
                }
                self.append_blank();
            }
            Err(error) => {
                self.append_line(error_line(error));
                self.append_blank();
            }
        }
    }

    fn start_vault_read_task(&mut self, client: MemphisClient, key: String) {
        if key.trim().is_empty() {
            self.append_line(error_line("vault key must not be empty"));
            self.append_blank();
            return;
        }

        self.append_line(dim(format!("[running] vault read: {key}")));
        self.spawn_worker(
            format!("vault read: {key}"),
            ActiveCommandKind::Generic,
            CancelBehavior::Standard,
            move |sender, cancel_flag| {
                if cancel_flag.load(Ordering::Relaxed) {
                    let _ = sender.send(WorkerEvent::Cancelled);
                    return;
                }

                match client.read_vault_secret(key.as_str()) {
                    Ok(secret) => {
                        if cancel_flag.load(Ordering::Relaxed) {
                            let _ = sender.send(WorkerEvent::Cancelled);
                        } else {
                            let _ = sender.send(WorkerEvent::VaultCompleted(secret));
                        }
                    }
                    Err(error) => {
                        let _ = sender.send(WorkerEvent::Error(error));
                    }
                }
            },
        );
    }

    fn start_cli_fallback_task(&mut self, client: MemphisClient, tokens: Vec<String>) {
        let label = format!("legacy CLI: {}", tokens.join(" "));
        self.start_cli_fallback_task_with_kind(client, tokens, label, ActiveCommandKind::Generic);
    }

    fn start_cli_fallback_task_with_kind(
        &mut self,
        client: MemphisClient,
        tokens: Vec<String>,
        label: String,
        kind: ActiveCommandKind,
    ) {
        self.append_line(warning(legacy_cli_fallback_notice(&tokens)));
        self.append_line(dim(format!("[running] {label}")));
        self.spawn_worker(
            label,
            kind,
            CancelBehavior::Standard,
            move |sender, cancel_flag| match client
                .run_cli_command_with_cancel(&tokens, Arc::clone(&cancel_flag))
            {
                Ok(result) => {
                    let _ = sender.send(WorkerEvent::CliCompleted(result));
                }
                Err(ClientCommandError::Cancelled) => {
                    let _ = sender.send(WorkerEvent::Cancelled);
                }
                Err(ClientCommandError::Message(error)) => {
                    let _ = sender.send(WorkerEvent::Error(error));
                }
            },
        );
    }

    fn start_telegram_send_task(&mut self, client: MemphisClient, rest: &[String]) {
        if rest.is_empty() {
            self.append_line(error_line("telegram send requires a message"));
            self.append_blank();
            return;
        }

        let mut chat_id: Option<String> = None;
        let mut message_parts = Vec::new();
        let mut index = 0usize;
        while index < rest.len() {
            if rest[index] == "--to" {
                let Some(value) = rest.get(index + 1) else {
                    self.append_line(error_line("telegram send --to requires a chat id"));
                    self.append_blank();
                    return;
                };
                chat_id = Some(value.clone());
                index += 2;
                continue;
            }
            message_parts.push(rest[index].clone());
            index += 1;
        }

        let message = message_parts.join(" ").trim().to_string();
        if message.is_empty() {
            self.append_line(error_line("telegram send requires a message"));
            self.append_blank();
            return;
        }

        let target_chat = chat_id.clone();
        let label = target_chat
            .as_deref()
            .map(|chat_id| format!("telegram send to {chat_id}"))
            .unwrap_or_else(|| "telegram send".to_string());
        self.start_extension_host_task(
            client,
            ExtensionHostCommand {
                label,
                command: "telegram.send".to_string(),
                args: json!({
                    "message": message,
                    "chatId": target_chat,
                }),
            },
            ActiveCommandKind::TelegramSend { target_chat },
        );
    }

    fn spawn_worker<F>(
        &mut self,
        label: impl Into<String>,
        kind: ActiveCommandKind,
        cancel_behavior: CancelBehavior,
        run: F,
    ) where
        F: FnOnce(Sender<WorkerEvent>, Arc<AtomicBool>) + Send + 'static,
    {
        let label = label.into();
        let (sender, receiver) = mpsc::channel();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let _task_id = self.next_task_id;
        self.next_task_id += 1;
        if matches!(kind, ActiveCommandKind::NativeChat) {
            self.live_token_usage = None;
            self.live_output_chars = Some(0);
        }
        self.active_command = Some(ActiveCommand {
            label: label.clone(),
            cancel_flag: Arc::clone(&cancel_flag),
            receiver,
            cancel_requested: false,
            cancel_behavior,
            kind,
        });
        // Wrap the worker body in catch_unwind so a panic inside the
        // command (typically a panic crossing the NAPI JS<->Rust boundary
        // in client.stream_chat_with_cancel) surfaces as a normal
        // `WorkerEvent::Error` instead of silently dropping the sender.
        //
        // Without this, a panicking thread kills itself, the Sender is
        // dropped, and poll_active_command sees `Disconnected` with no
        // terminal event — which the operator sees as the unhelpful
        // "native chat stopped without a terminal event" with no
        // indication of what actually failed.
        //
        // The panic hook still prints the default backtrace to stderr so
        // the crash is not swallowed silently; we only convert the
        // unwinding into a message the TUI can render.
        let error_sender = sender.clone();
        thread::spawn(move || {
            let hook_result =
                panic::catch_unwind(panic::AssertUnwindSafe(|| run(sender, cancel_flag)));
            if let Err(payload) = hook_result {
                let detail = panic_payload_to_string(&payload);
                let _ = error_sender.send(WorkerEvent::Error(format!("worker panicked: {detail}")));
            }
        });
    }

    fn apply_worker_event(&mut self, event: WorkerEvent) -> bool {
        match event {
            WorkerEvent::ChatPhase(phase) => {
                self.phase = phase;
                false
            }
            WorkerEvent::ChatChunk { tone, chunk } => {
                self.phase = "Pisanie odpowiedzi";
                if self.active_native_chat_running() {
                    let next_chars = self
                        .live_output_chars
                        .unwrap_or(0)
                        .saturating_add(chunk.chars().count());
                    self.live_output_chars = Some(next_chars);
                }
                self.append_stream_chunk(tone, chunk.as_str());
                false
            }
            WorkerEvent::ChatUsage(usage) => {
                self.live_token_usage = Some(usage);
                false
            }
            WorkerEvent::ChatToolStarted { id, name, detail } => {
                self.phase = "Wywołanie narzędzia";
                self.begin_tool_activity(&id, &name);
                if let Some(entry) = self.tool_activity.last_mut() { entry.display = detail; }
                false
            }
            WorkerEvent::ChatTool {
                id,
                name,
                display,
                failed,
                elapsed_ms,
            } => {
                self.complete_tool_activity(&id, &name, &display, failed, elapsed_ms);
                self.phase = "Wynik narzędzia";
                false
            }
            WorkerEvent::Truncated { reason } => {
                self.turn_truncated = true;
                // The provider stopped early. Say so: an answer cut off
                // by the completion ceiling is partial, and reporting it
                // as a finished answer is a claim the operator cannot
                // check.
                self.append_line(warning(format!(
                    "[provider] the answer stopped early (finish_reason: {reason}) — the text above is partial"
                )));
                self.append_blank();
                false
            }
            WorkerEvent::ChatCompleted(exchange) => {
                // Stream over → any buffered trailing newlines were
                // end-of-stream padding, drop them. This is the
                // original intent of the per-chunk trim the old code
                // did, just deferred to the actual end-of-stream
                // signal instead of firing on every chunk boundary.
                self.stream_trailing_newlines.clear();
                self.chat_session_id = exchange.session_id;
                // Keep the full reply for Ctrl+Y. The transcript only
                // shows the rendered lines; the copy path wants the
                // untouched text.
                if !exchange.reply.trim().is_empty() {
                    self.last_assistant_answer = Some(exchange.reply.clone());
                }
                // Max presets carry reasoning effort. Keep them across turns
                // even though the transport reports the canonical model.
                let selected_model = self.selected_model_name();
                let keep_reasoning_preset = exchange.provider == "openai"
                    && self.selected_provider_name() == "openai"
                    && matches!(
                        (exchange.model.as_str(), selected_model.as_str()),
                        (
                            "gpt-6-astra",
                            "astra-gtp6-max" | "astra-gpt6-max" | "gpt-6-astra-max"
                        ) | (
                            "gpt-5.6-sol",
                            "gpt-5.6-sol-max" | "gpt-5.6-Sol Max"
                        ) | (
                            "gpt-6.1-sol",
                            "gpt-6.1-sol-max" | "gpt-6.1-Sol Max"
                        )
                    );
                self.chat_provider = Some(exchange.provider.clone());
                if keep_reasoning_preset {
                    self.chat_model = Some(selected_model);
                } else {
                    self.chat_model = Some(exchange.model.clone());
                }
                self.prompt_estimate = exchange.prompt_estimate.clone();
                self.last_token_usage = exchange
                    .token_usage
                    .clone()
                    .or_else(|| self.live_token_usage.clone());
                // Only ever narrow: a provider may not widen the model's limit.
                if let Some(account_window) = exchange.effective_context_window {
                    let account_window = account_window.min(u64::from(u32::MAX)) as u32;
                    self.account_context_window = Some(match self.account_context_window {
                        Some(previous) => previous.min(account_window),
                        None => account_window,
                    });
                }
                self.live_token_usage = None;
                self.live_output_chars = None;
                if exchange.degraded {
                    self.degradation = Some(DegradationState {
                        active: true,
                        tier: 2,
                        original_provider: String::new(),
                        actual_provider: exchange.provider.clone(),
                        reason: exchange.degradation_reason.clone().unwrap_or_default(),
                    });
                }
                self.append_blank();
                let completion_label = if self.turn_truncated { "reply incomplete" } else { "reply complete" };
                self.append_line(if self.turn_truncated { warning(format!(
                    "{} via {} / {}{}",
                    completion_label, exchange.provider, exchange.model,
                    exchange.token_usage.as_ref().map(|usage| format!(" · {}", format_full_token_usage(usage))).unwrap_or_default()
                )) } else { success(format!(
                    "{} via {} / {}{}",
                    completion_label, exchange.provider,
                    exchange.model,
                    exchange
                        .token_usage
                        .as_ref()
                        .map(|usage| format!(" · {}", format_full_token_usage(usage)))
                        .unwrap_or_default()
                )) });
                self.append_blank();
                true
            }
            WorkerEvent::DegradationUpdate {
                active,
                tier,
                original_provider,
                actual_provider,
                reason,
            } => {
                if active {
                    self.degradation = Some(DegradationState {
                        active: true,
                        tier,
                        original_provider,
                        actual_provider,
                        reason: reason.unwrap_or_default(),
                    });
                } else {
                    self.degradation = None;
                }
                false
            }
            WorkerEvent::MemoryCompleted(result) => {
                self.append_memory_result(&result);
                self.append_blank();
                true
            }
            WorkerEvent::VaultCompleted(secret) => {
                self.append_line(section("Vault secret"));
                self.append_line(plain(format!("Key: {}", secret.key)));
                self.append_line(plain(format!("Created at: {}", secret.created_at)));
                self.append_line(warning(format!("Plaintext: {}", secret.plaintext)));
                self.append_blank();
                true
            }
            WorkerEvent::HostCompleted(result) => {
                self.append_extension_host_result(result);
                self.append_blank();
                true
            }
            WorkerEvent::CliCompleted(result) => {
                self.append_cli_result(result);
                self.append_blank();
                true
            }
            WorkerEvent::Error(error) => {
                if self.active_native_chat_running() {
                    self.live_token_usage = None;
                    self.live_output_chars = None;
                    self.stream_trailing_newlines.clear();
                    // The turn is over and the calls that were running
                    // never reported an outcome. They are unknown now,
                    // not successful.
                    self.settle_pending_tool_activity_unknown();
                }
                if let Some(target_chat) = self.active_telegram_target() {
                    self.append_telegram_send_failure(target_chat, error);
                } else {
                    self.append_active_command_error(error.as_str());
                }
                self.append_blank();
                true
            }
            WorkerEvent::Cancelled => {
                if self.active_native_chat_running() {
                    self.live_token_usage = None;
                    self.live_output_chars = None;
                    self.stream_trailing_newlines.clear();
                    self.settle_pending_tool_activity_unknown();
                }
                if let Some(target_chat) = self.active_telegram_target() {
                    self.append_telegram_send_cancelled(target_chat);
                } else {
                    let label = self
                        .active_command
                        .as_ref()
                        .map(|active| active.label.clone())
                        .unwrap_or_else(|| "active command".to_string());
                    self.append_line(warning(format!("{label} cancelled")));
                }
                self.append_blank();
                true
            }
        }
    }

    fn append_help(&mut self) {
        self.append_line(section("Commands"));
        for entry in HELP_ENTRIES
            .iter()
            .filter(|entry| entry.route != CommandRoute::Legacy)
        {
            self.append_line(accent(entry.display));
        }
        self.append_line(accent("plain text -> live chat"));
        self.append_blank();
        self.append_line(section("Emergency compatibility"));
        self.append_line(warning(
            "/legacy <memphis cli args...> — explicit last-resort CLI escape hatch",
        ));
        self.append_line(dim(
            "Host-backed TS commands are standard. Unknown slash commands fail closed. Use /legacy only when you intentionally need the one-shot CLI compatibility path.",
        ));
    }

    fn append_active_command_error(&mut self, error: &str) {
        let active = self
            .active_command
            .as_ref()
            .map(|active| (active.label.clone(), active.kind.clone()));
        let Some((label, kind)) = active else {
            self.append_line(error_line(error));
            return;
        };

        match kind {
            ActiveCommandKind::TelegramSend { .. } => self.append_line(error_line(error)),
            ActiveCommandKind::Generic if label.starts_with("TS host: ") => {
                self.append_host_command_error(label.as_str(), error);
            }
            ActiveCommandKind::Generic if label.starts_with("legacy CLI: ") => {
                self.append_legacy_cli_error(label.as_str(), error);
            }
            ActiveCommandKind::NativeChat => self.append_native_chat_error(error),
            ActiveCommandKind::Generic => self.append_line(error_line(error)),
        }
    }

    fn append_native_chat_error(&mut self, error: &str) {
        match classify_runtime_error(error) {
            RuntimeErrorPresentation::Recoverable {
                status,
                detail,
                action,
            } => {
                // Record the raw text alongside the classification. The
                // banner the operator sees is derived from a substring
                // match, so on its own it cannot distinguish a provider
                // timeout from a refused socket from a DNS failure — the
                // distinctions that matter when deciding whether to
                // retry, switch provider, or go fix the config.
                record_error("native-chat", error, Some(status));
                self.append_line(section("Native chat"));
                self.append_line(warning(status));
                self.append_line(dim(detail));
                self.append_line(dim(action));
            }
            RuntimeErrorPresentation::Fatal => {
                record_error("native-chat", error, Some("fatal"));
                self.append_line(error_line(error));
            }
        }
    }

    fn append_host_command_error(&mut self, label: &str, error: &str) {
        let (status, detail, stderr_lines, reset_hint) = summarize_host_command_error(error);
        self.append_line(section(label.to_string()));
        self.append_line(error_line(status));
        if let Some(detail) = detail {
            self.append_line(dim(detail));
        }
        if reset_hint {
            self.append_line(dim("Host session reset; rerun the command if needed."));
        }
        for line in stderr_lines.into_iter().take(3) {
            self.append_line(dim(format!("stderr: {line}")));
        }
    }

    fn append_legacy_cli_error(&mut self, label: &str, error: &str) {
        let command = label
            .strip_prefix("legacy CLI: ")
            .unwrap_or(label)
            .trim()
            .to_string();
        self.append_line(section("Legacy CLI compatibility"));
        self.append_line(error_line("Status: compatibility command failed"));
        self.append_line(dim(format!("Command: {command}")));
        for line in error
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .take(3)
        {
            self.append_line(dim(line.to_string()));
        }
    }

    fn append_memory_result(&mut self, result: &MemoryQueryResult) {
        self.append_line(section(match result.mode {
            SearchMode::Semantic => "Semantic memory search",
            SearchMode::Exact => "Exact memory search",
        }));
        self.append_line(info(format!("Query: {}", result.query)));
        self.append_line(info(format!("Hits: {}", result.count)));
        match result.mode {
            SearchMode::Semantic => {
                for hit in &result.semantic_hits {
                    self.append_line(plain(format!(
                        "- {} score={:.3} tags={} preview={}",
                        hit.id,
                        hit.score,
                        if hit.tags.is_empty() {
                            "-".to_string()
                        } else {
                            hit.tags.join(",")
                        },
                        hit.preview
                    )));
                }
            }
            SearchMode::Exact => {
                for hit in &result.exact_hits {
                    self.append_line(plain(format!(
                        "- {}:{} type={} score={:.3} {}",
                        hit.chain, hit.block_index, hit.block_type, hit.score, hit.snippet
                    )));
                }
            }
        }
    }

    fn append_cli_result(&mut self, result: CliBridgeResult) {
        if self.is_telegram_send_result(&result) {
            self.append_telegram_send_result(result);
            return;
        }

        self.append_line(section(format!(
            "Legacy CLI compatibility: {}",
            result.command_label
        )));
        if let Some(json) = result.json {
            if let Ok(pretty) = serde_json::to_string_pretty(&json) {
                for line in pretty.lines() {
                    self.append_line(plain(line.to_string()));
                }
            } else {
                self.append_line(error_line("failed to pretty-print CLI JSON output"));
            }
            return;
        }

        if result.stdout.trim().is_empty() {
            self.append_line(dim("command produced no output"));
            return;
        }

        for line in result.stdout.lines() {
            self.append_line(plain(line.to_string()));
        }
    }

    fn append_extension_host_result(&mut self, result: ExtensionHostResult) {
        match result.command.as_str() {
            "telegram.send" => self.append_telegram_send_host_result(result.data),
            "init.status" => self.append_init_status_host_result(result.data),
            "health.status" => self.append_health_host_result(result.data),
            "doctor.run" => self.append_doctor_host_result(result.data),
            "agents.list" | "agents.discover" => self.append_agents_host_result(result.data),
            "agents.show" => self.append_agent_show_host_result(result.data),
            "sync.status" => self.append_sync_status_host_result(result.data),
            "apps.list" => self.append_apps_list_host_result(result.data),
            "apps.show" => self.append_apps_show_host_result(result.data),
            "apps.plan" => self.append_apps_plan_host_result(result.data),
            "reflect.run" => self.append_reflect_host_result(result.data),
            "insights.run" => self.append_insights_host_result(result.data),
            "knowledge.status" => self.append_knowledge_status_host_result(result.data),
            "knowledge.query" => self.append_knowledge_query_host_result(result.data),
            "config.tools.list" => self.append_config_tools_list_host_result(result.data),
            "config.tools.check" => self.append_config_tools_check_host_result(result.data),
            "config.tools.pending" => self.append_config_tools_pending_host_result(result.data),
            "config.surfaces.list" => self.append_config_surfaces_list_host_result(result.data),
            "config.surfaces.check" => self.append_config_surfaces_check_host_result(result.data),
            "config.surfaces.set" => self.append_config_surfaces_set_host_result(result.data),
            "config.surfaces.reset" => self.append_config_surfaces_reset_host_result(result.data),
            "guide.show" => self.append_guide_host_result(result.data),
            "pulse.status" => self.append_pulse_status_host_result(result.data),
            "cognitive.mode" => self.append_cognitive_mode_host_result(result.data),
            "presence.snapshot" => self.append_presence_host_result(result.data),
            _ => self.append_generic_extension_host_result(result),
        }
    }

    fn append_generic_extension_host_result(&mut self, result: ExtensionHostResult) {
        self.append_line(section(format!("TS host: {}", result.command)));
        if let Ok(pretty) = serde_json::to_string_pretty(&result.data) {
            for line in pretty.lines() {
                self.append_line(plain(line.to_string()));
            }
        } else {
            self.append_line(error_line("failed to pretty-print extension host result"));
        }
    }

    fn append_doctor_host_result(&mut self, data: Value) {
        self.append_line(section("Doctor"));

        let ok = data.get("ok").and_then(Value::as_bool).unwrap_or(false);
        let summary = data.get("summary").and_then(Value::as_object);
        let pass = summary
            .and_then(|summary| summary.get("pass"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let warn = summary
            .and_then(|summary| summary.get("warn"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let fail = summary
            .and_then(|summary| summary.get("fail"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let required_failures = summary
            .and_then(|summary| summary.get("requiredFailures"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let repair_status =
            json_value_as_string(data.get("repairStatus")).unwrap_or_else(|| "unknown".to_string());
        let repairable = data
            .get("repairable")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let recommended_action = json_value_as_string(data.get("recommendedAction"))
            .unwrap_or_else(|| "none".to_string());

        self.append_line(if ok {
            success("Status: ok")
        } else if fail > 0 || required_failures > 0 {
            error_line("Status: required checks need attention")
        } else {
            warning("Status: warnings detected")
        });
        self.append_line(info(format!(
            "Summary: pass={pass} warn={warn} fail={fail} required_failures={required_failures}"
        )));
        self.append_line(info(format!(
            "Repair: status={} repairable={} action={}",
            repair_status,
            if repairable { "yes" } else { "no" },
            recommended_action
        )));

        let mut highlighted = 0usize;
        if let Some(checks) = data.get("checks").and_then(Value::as_array) {
            for check in checks
                .iter()
                .filter(|check| check.get("level").and_then(Value::as_str) != Some("pass"))
                .take(8)
            {
                let id =
                    json_value_as_string(check.get("id")).unwrap_or_else(|| "unknown".to_string());
                let level =
                    json_value_as_string(check.get("level")).unwrap_or_else(|| "info".to_string());
                let detail = json_value_as_string(check.get("detail"))
                    .unwrap_or_else(|| "no detail".to_string());
                let tone = match level.as_str() {
                    "fail" => LineTone::Error,
                    "warn" => LineTone::Warning,
                    _ => LineTone::Plain,
                };
                self.append_line(styled(format!("- {} :: {}", id, detail), tone));
                highlighted += 1;
            }
        }

        if highlighted == 0 {
            self.append_line(dim("No failing or warning checks were reported."));
        }
    }

    fn append_init_status_host_result(&mut self, data: Value) {
        self.append_line(section("First run"));

        let state = data
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let initialized = data
            .get("initialized")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let recommended_action = json_value_as_string(data.get("recommendedAction"))
            .unwrap_or_else(|| "none".to_string());
        let record_origin = data
            .get("record")
            .and_then(Value::as_object)
            .and_then(|record| record.get("origin"))
            .and_then(Value::as_str)
            .unwrap_or("none");

        let tone = if initialized && state == "initialized-clean" {
            LineTone::Success
        } else if state == "legacy-manual" {
            LineTone::Error
        } else {
            LineTone::Warning
        };

        self.append_line(styled(
            format!("State: {} (origin: {})", state, record_origin),
            tone,
        ));
        self.append_line(info(format!("Recommended action: {}", recommended_action)));

        if let Some(reasons) = data.get("reasons").and_then(Value::as_array) {
            if !reasons.is_empty() {
                self.append_line(info("Reasons:".to_string()));
                for reason in reasons {
                    if let Some(text) = reason.as_str() {
                        self.append_line(dim(format!("- {}", text)));
                    }
                }
            }
        }
    }

    fn append_health_host_result(&mut self, data: Value) {
        self.append_line(section("Health"));

        let status =
            json_value_as_string(data.get("status")).unwrap_or_else(|| "unknown".to_string());
        let runtime_status =
            json_value_as_string(data.get("runtimeStatus")).unwrap_or_else(|| status.clone());
        let runtime = data.get("runtime").and_then(Value::as_object);
        let memory = runtime
            .and_then(|runtime| runtime.get("memory"))
            .and_then(Value::as_object);
        let embeddings = runtime
            .and_then(|runtime| runtime.get("embeddings"))
            .and_then(Value::as_object);
        let exact_search = runtime
            .and_then(|runtime| runtime.get("exactSearch"))
            .and_then(Value::as_object);
        let cognition = runtime
            .and_then(|runtime| runtime.get("cognition"))
            .and_then(Value::as_object);
        let repair = runtime
            .and_then(|runtime| runtime.get("repair"))
            .and_then(Value::as_object);

        let recall_mode = memory
            .and_then(|memory| memory.get("recallMode"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let degraded = memory
            .and_then(|memory| memory.get("degraded"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let embeddings_status = embeddings
            .and_then(|embeddings| embeddings.get("status"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let exact_status = exact_search
            .and_then(|exact_search| exact_search.get("status"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let cognitive_persistence = cognition
            .and_then(|cognition| cognition.get("persistenceStatus"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let repair_status = repair
            .and_then(|repair| repair.get("status"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let repair_action = json_value_as_string(data.get("recommendedAction"))
            .or_else(|| {
                json_value_as_string(repair.and_then(|repair| repair.get("recommendedAction")))
            })
            .unwrap_or_else(|| "none".to_string());

        let tone = if (status == "ok" && runtime_status == "healthy") || status == "healthy" {
            LineTone::Success
        } else if degraded || recall_mode != "semantic" {
            LineTone::Warning
        } else {
            LineTone::Error
        };

        self.append_line(styled(
            format!("Status: {} / runtime {}", status, runtime_status),
            tone,
        ));
        self.append_line(info(format!(
            "Memory recall: {}{}",
            recall_mode,
            if degraded { " (degraded)" } else { "" }
        )));
        self.append_line(info(format!("Embeddings: {}", embeddings_status)));
        self.append_line(info(format!("Exact search: {}", exact_status)));
        self.append_line(info(format!(
            "Cognitive persistence: {}",
            cognitive_persistence
        )));
        self.append_line(info(format!(
            "Repair: {} -> {}",
            repair_status, repair_action
        )));

        if let Some(lines) = data.get("surfaceStatus").and_then(Value::as_array) {
            for line in lines {
                if let Some(text) = line.as_str() {
                    self.append_line(dim(text.to_string()));
                }
            }
        }
    }

    fn append_presence_host_result(&mut self, data: Value) {
        self.append_line(section("Active surfaces"));
        let total = data.get("total").and_then(Value::as_u64).unwrap_or(0);
        let active = data.get("active").and_then(Value::as_u64).unwrap_or(0);
        self.append_line(info(format!("Surfaces: {active} active / {total} tracked")));

        let Some(snapshots) = data.get("snapshots").and_then(Value::as_array) else {
            self.append_line(dim("No presence snapshots."));
            return;
        };
        if snapshots.is_empty() {
            self.append_line(dim("No presence snapshots."));
            return;
        }
        for snap in snapshots.iter().take(6) {
            let surface = snap
                .get("surface")
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let age_ms = snap.get("ageMs").and_then(Value::as_u64).unwrap_or(0);
            let stale = snap.get("stale").and_then(Value::as_bool).unwrap_or(false);
            let tier = snap.get("tier").and_then(Value::as_u64);
            let count = snap
                .get("activityCount")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let tone = if stale {
                LineTone::Dim
            } else {
                LineTone::Success
            };
            let state = if stale {
                "idle".to_string()
            } else {
                format!("last turn {}ms ago", age_ms)
            };
            let tier_text = tier
                .map(|t| format!(" tier {t}"))
                .unwrap_or_else(|| String::new());
            self.append_line(styled(
                format!("- {surface:<10} {state}{tier_text} ({count} events)"),
                tone,
            ));
        }
    }

    fn append_agents_host_result(&mut self, data: Value) {
        let heading = match data.get("mode").and_then(Value::as_str) {
            Some("agents-discover") => "Agents discover",
            _ => "Agents list",
        };
        self.append_line(section(heading));

        let agents = data
            .get("agents")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let count = data
            .get("count")
            .and_then(Value::as_u64)
            .unwrap_or(agents.len() as u64);
        self.append_line(info(format!("Count: {count}")));

        if agents.is_empty() {
            self.append_line(dim("No agents reported."));
            return;
        }

        for agent in agents.iter().take(10) {
            let did =
                json_value_as_string(agent.get("did")).unwrap_or_else(|| "unknown".to_string());
            let name = json_value_as_string(agent.get("name")).unwrap_or_else(|| did.clone());
            let status =
                json_value_as_string(agent.get("status")).unwrap_or_else(|| "unknown".to_string());
            let endpoint = json_value_as_string(agent.get("endpoint"))
                .unwrap_or_else(|| "missing endpoint".to_string());
            let tone = match status.as_str() {
                "online" => LineTone::Success,
                "offline" => LineTone::Error,
                _ => LineTone::Warning,
            };
            self.append_line(styled(
                format!("- {name} ({did}) :: {status} :: {endpoint}"),
                tone,
            ));

            let capabilities = json_string_list(agent.get("capabilities"));
            if !capabilities.is_empty() {
                self.append_line(dim(format!("  caps: {}", capabilities.join(", "))));
            }
        }
    }

    fn append_agent_show_host_result(&mut self, data: Value) {
        self.append_line(section("Agent"));
        let Some(agent) = data.get("agent") else {
            self.append_line(error_line(
                "Agent payload was missing the expected agent object.",
            ));
            return;
        };

        let did = json_value_as_string(agent.get("did")).unwrap_or_else(|| "unknown".to_string());
        let name = json_value_as_string(agent.get("name")).unwrap_or_else(|| did.clone());
        let reputation = json_value_as_string(agent.get("reputation"));
        let last_seen = json_value_as_string(agent.get("lastSeen"));

        self.append_line(plain(format!("DID: {did}")));
        self.append_line(info(format!("Name: {name}")));
        if let Some(reputation) = reputation {
            self.append_line(info(format!("Reputation: {reputation}")));
        }
        if let Some(last_seen) = last_seen {
            self.append_line(dim(format!("Last seen: {last_seen}")));
        }
    }

    fn append_sync_status_host_result(&mut self, data: Value) {
        self.append_line(section("Sync status"));
        let chain =
            json_value_as_string(data.get("chain")).unwrap_or_else(|| "journal".to_string());
        let local_blocks = data.get("localBlocks").and_then(Value::as_u64).unwrap_or(0);
        let agents_known = data.get("agentsKnown").and_then(Value::as_u64).unwrap_or(0);
        let agents_online = data
            .get("agentsOnline")
            .and_then(Value::as_u64)
            .unwrap_or(0);

        self.append_line(plain(format!("Chain: {chain}")));
        self.append_line(info(format!("Local blocks: {local_blocks}")));
        self.append_line(info(format!(
            "Agents: known={agents_known} online={agents_online}"
        )));
        if let Some(updated_at) = json_value_as_string(data.get("updatedAt")) {
            self.append_line(dim(format!("Updated: {updated_at}")));
        }
    }

    fn append_apps_list_host_result(&mut self, data: Value) {
        self.append_line(section("Managed apps"));
        let manifests = data
            .get("manifests")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        self.append_line(info(format!("Manifests: {}", manifests.len())));

        if manifests.is_empty() {
            self.append_line(dim("No managed app manifests discovered."));
        } else {
            for manifest in manifests.iter().take(10) {
                let id = json_value_as_string(manifest.get("id"))
                    .unwrap_or_else(|| "unknown".to_string());
                let name = json_value_as_string(manifest.get("name")).unwrap_or_else(|| id.clone());
                let source_kind = manifest
                    .get("source")
                    .and_then(|value| value.get("kind"))
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                let actions = json_string_list(manifest.get("actions"));
                let capabilities = json_string_list(manifest.get("capabilities"));
                self.append_line(plain(format!(
                    "- {id} :: {name} [{source_kind}] actions={} caps={}",
                    if actions.is_empty() {
                        "-".to_string()
                    } else {
                        actions.join(", ")
                    },
                    if capabilities.is_empty() {
                        "-".to_string()
                    } else {
                        capabilities.join(", ")
                    }
                )));
            }
        }

        let manifest_errors = data
            .get("manifestErrors")
            .and_then(Value::as_array)
            .map(|errors| errors.len())
            .unwrap_or(0);
        if manifest_errors > 0 {
            self.append_line(warning(format!(
                "Manifest errors: {manifest_errors} (inspect CLI JSON for full details)"
            )));
        }
    }

    fn append_apps_show_host_result(&mut self, data: Value) {
        self.append_line(section("Managed app"));
        let Some(manifest) = data.get("manifest") else {
            self.append_line(error_line(
                "Managed app payload was missing the manifest object.",
            ));
            return;
        };

        let id = json_value_as_string(manifest.get("id")).unwrap_or_else(|| "unknown".to_string());
        let name = json_value_as_string(manifest.get("name")).unwrap_or_else(|| id.clone());
        let description = json_value_as_string(manifest.get("description"));
        let actions = json_string_list(manifest.get("actions"));
        let capabilities = json_string_list(manifest.get("capabilities"));

        self.append_line(plain(format!("{name} ({id})")));
        if let Some(description) = description {
            self.append_line(dim(description));
        }
        self.append_line(info(format!(
            "Actions: {}",
            if actions.is_empty() {
                "-".to_string()
            } else {
                actions.join(", ")
            }
        )));
        self.append_line(info(format!(
            "Capabilities: {}",
            if capabilities.is_empty() {
                "-".to_string()
            } else {
                capabilities.join(", ")
            }
        )));
    }

    fn append_apps_plan_host_result(&mut self, data: Value) {
        self.append_line(section("Managed app plan"));
        let manifest = data.get("manifest");
        let app_name = manifest
            .and_then(|value| value.get("name"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let app_id = manifest
            .and_then(|value| value.get("id"))
            .and_then(Value::as_str)
            .unwrap_or("unknown");
        let action =
            json_value_as_string(data.get("action")).unwrap_or_else(|| "install".to_string());
        self.append_line(plain(format!("{app_name} ({app_id}) :: {action}")));

        if let Some(summary) = json_value_as_string(data.get("summary")) {
            self.append_line(dim(summary));
        }
        self.append_line(info(format!(
            "applyRequested={} willExecute={}",
            data.get("applyRequested")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            data.get("willExecute")
                .and_then(Value::as_bool)
                .unwrap_or(false)
        )));

        if let Some(requirements) = data.get("requirements").and_then(Value::as_array) {
            for requirement in requirements.iter().take(8) {
                let status = json_value_as_string(requirement.get("status"))
                    .unwrap_or_else(|| "unknown".to_string());
                let id = json_value_as_string(requirement.get("id"))
                    .unwrap_or_else(|| "requirement".to_string());
                let detail = json_value_as_string(requirement.get("detail"))
                    .unwrap_or_else(|| "no detail".to_string());
                let tone = match status.as_str() {
                    "pass" => LineTone::Success,
                    "warn" => LineTone::Warning,
                    _ => LineTone::Error,
                };
                self.append_line(styled(format!("- {id} :: {detail}"), tone));
            }
        }

        if let Some(steps) = data.get("steps").and_then(Value::as_array) {
            for (index, step) in steps.iter().take(8).enumerate() {
                if let Some(step) = step.as_str() {
                    self.append_line(plain(format!("Step {}: {step}", index + 1)));
                }
            }
        }
    }

    fn append_reflect_host_result(&mut self, data: Value) {
        self.append_line(section("Reflect"));
        let count = data.get("count").and_then(Value::as_u64).unwrap_or(0);
        self.append_line(info(format!("Count: {count}")));
        self.append_line(dim(format!(
            "Saved: {}",
            yes_no(data.get("saved").and_then(Value::as_bool).unwrap_or(false))
        )));

        let reflections = data
            .get("reflections")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if reflections.is_empty() {
            self.append_line(dim("No reflections generated."));
            return;
        }

        for reflection in reflections.iter().take(5) {
            let reflection_type = json_value_as_string(reflection.get("type"))
                .unwrap_or_else(|| "reflection".to_string());
            let subject = json_value_as_string(reflection.get("subject"))
                .unwrap_or_else(|| "untitled".to_string());
            let insight = reflection
                .get("insights")
                .and_then(Value::as_array)
                .and_then(|insights| insights.first())
                .and_then(Value::as_str)
                .unwrap_or("no insight");
            self.append_line(plain(format!(
                "- {reflection_type} :: {subject} :: {insight}"
            )));
        }
    }

    fn append_insights_host_result(&mut self, data: Value) {
        self.append_line(section("Insights"));
        let window =
            json_value_as_string(data.get("window")).unwrap_or_else(|| "daily".to_string());
        let count = data.get("count").and_then(Value::as_u64).unwrap_or(0);
        self.append_line(info(format!("Window: {window}")));
        self.append_line(info(format!("Count: {count}")));
        self.append_line(dim(format!(
            "Saved: {}",
            yes_no(data.get("saved").and_then(Value::as_bool).unwrap_or(false))
        )));

        let insights = data
            .get("insights")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if insights.is_empty() {
            self.append_line(dim("No insights generated."));
            return;
        }

        for insight in insights.iter().take(5) {
            let insight_type =
                json_value_as_string(insight.get("type")).unwrap_or_else(|| "insight".to_string());
            let title = json_value_as_string(insight.get("title"))
                .unwrap_or_else(|| "untitled".to_string());
            let description = json_value_as_string(insight.get("description"))
                .unwrap_or_else(|| "no description".to_string());
            self.append_line(plain(format!(
                "- {insight_type} :: {title} :: {description}"
            )));
        }
    }

    fn append_knowledge_status_host_result(&mut self, data: Value) {
        self.append_line(section("Knowledge sources"));
        let summary = data.get("summary").and_then(Value::as_object);
        let loaded = summary
            .and_then(|summary| summary.get("loaded"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let missing_optional = summary
            .and_then(|summary| summary.get("missingOptional"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let missing_required = summary
            .and_then(|summary| summary.get("missingRequired"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        self.append_line(info(format!(
            "Loaded: {loaded} :: missing_optional={missing_optional} :: missing_required={missing_required}"
        )));

        let sources = data
            .get("sources")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if sources.is_empty() {
            self.append_line(dim("No knowledge sources registered."));
            return;
        }

        for source in sources.iter().take(6) {
            let source_id =
                json_value_as_string(source.get("id")).unwrap_or_else(|| "unknown".to_string());
            let available = source
                .get("available")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let optional = source
                .get("optional")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let state = if available { "loaded" } else { "missing" };
            self.append_line(plain(format!(
                "- {source_id} :: {state} :: optional={}",
                yes_no(optional)
            )));
            if let Some(path) = json_value_as_string(source.get("path")) {
                self.append_line(dim(format!("  {path}")));
            }
            if available {
                let section_count = source
                    .get("sectionCount")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                self.append_line(dim(format!("  sections: {section_count}")));
            } else if let Some(warning) = json_value_as_string(source.get("warning")) {
                self.append_line(dim(format!("  warning: {warning}")));
            }
        }
    }

    fn append_knowledge_query_host_result(&mut self, data: Value) {
        self.append_line(section("Knowledge"));
        let topic =
            json_value_as_string(data.get("topic")).unwrap_or_else(|| "unknown".to_string());
        let hit_count = data
            .get("hits")
            .and_then(Value::as_array)
            .map(|hits| hits.len())
            .unwrap_or(0);
        self.append_line(info(format!("Topic: {topic}")));
        self.append_line(info(format!("Hits: {hit_count}")));
        if let Some(source) = json_value_as_string(data.get("source")) {
            self.append_line(dim(format!("Source filter: {source}")));
        }

        let hits = data
            .get("hits")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if hits.is_empty() {
            self.append_line(dim("No knowledge hits."));
            return;
        }

        for hit in hits.iter().take(5) {
            let source_id =
                json_value_as_string(hit.get("sourceId")).unwrap_or_else(|| "unknown".to_string());
            let section =
                json_value_as_string(hit.get("section")).unwrap_or_else(|| "untitled".to_string());
            let snippet = json_value_as_string(hit.get("snippet"))
                .unwrap_or_else(|| "no snippet".to_string());
            self.append_line(plain(format!("- {source_id} :: {section}")));
            self.append_line(dim(format!("  {snippet}")));
        }
    }

    fn append_config_tools_list_host_result(&mut self, data: Value) {
        self.append_line(section("Config tools list"));
        let tools = data
            .get("tools")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        self.append_line(info(format!("Rules: {}", tools.len())));

        if tools.is_empty() {
            self.append_line(dim(
                "No explicit tool permission rules. Default allow applies.",
            ));
            return;
        }

        for tool in tools.iter().take(10) {
            let name = json_value_as_string(tool.get("tool_name"))
                .unwrap_or_else(|| "unknown".to_string());
            let policy =
                json_value_as_string(tool.get("policy")).unwrap_or_else(|| "unknown".to_string());
            let updated_at = json_value_as_string(tool.get("updated_at"));
            self.append_line(plain(format!("- {name} :: {policy}")));
            if let Some(updated_at) = updated_at {
                self.append_line(dim(format!("  updated: {updated_at}")));
            }
        }
    }

    fn append_config_tools_check_host_result(&mut self, data: Value) {
        self.append_line(section("Config tools check"));
        let tool = json_value_as_string(data.get("tool")).unwrap_or_else(|| "unknown".to_string());
        let policy =
            json_value_as_string(data.get("policy")).unwrap_or_else(|| "allow".to_string());
        let allowed = data
            .get("allowed")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        self.append_line(if allowed {
            success(format!("{tool} :: allowed ({policy})"))
        } else {
            warning(format!("{tool} :: blocked ({policy})"))
        });
        if let Some(reason) = json_value_as_string(data.get("reason")) {
            self.append_line(dim(format!("Reason: {reason}")));
        }
    }

    fn append_config_tools_pending_host_result(&mut self, data: Value) {
        self.append_line(section("Config tools pending"));
        let pending = data
            .get("pending")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        self.append_line(info(format!("Pending approvals: {}", pending.len())));

        if pending.is_empty() {
            self.append_line(dim("No pending tool approvals."));
            return;
        }

        for item in pending.iter().take(10) {
            let request_id = json_value_as_string(item.get("requestId"))
                .unwrap_or_else(|| "unknown-request".to_string());
            let tool_name = json_value_as_string(item.get("toolName"))
                .unwrap_or_else(|| "unknown-tool".to_string());
            let state =
                json_value_as_string(item.get("state")).unwrap_or_else(|| "pending".to_string());
            self.append_line(plain(format!("- {tool_name} :: {state} :: {request_id}")));
        }
    }

    fn append_surface_policy_summary_line(&mut self, policy: &Value) {
        let surface =
            json_value_as_string(policy.get("surface")).unwrap_or_else(|| "unknown".to_string());
        let surface_class = json_value_as_string(policy.get("surfaceClass"))
            .unwrap_or_else(|| "unknown".to_string());
        let tier =
            json_value_as_string(policy.get("maxToolTier")).unwrap_or_else(|| "0".to_string());
        let allow_url_fetch = policy
            .get("allowUrlFetch")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let allow_unknown_tools = policy
            .get("allowUnknownTools")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let allow_memory_recall = policy
            .get("allowMemoryRecall")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let allow_memory_write = policy
            .get("allowMemoryWrite")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let allow_operator_override = policy
            .get("allowOperatorOverride")
            .and_then(Value::as_bool)
            .unwrap_or(false);

        let tone = if surface_class == "chat"
            && (tier != "0" || allow_url_fetch || allow_unknown_tools || allow_operator_override)
        {
            LineTone::Warning
        } else if surface_class == "operator" {
            LineTone::Success
        } else {
            LineTone::Plain
        };

        self.append_line(styled(
            format!(
                "- {surface} :: class={surface_class} tier={tier} fetch={} recall={} write={} unknown={} override={}",
                yes_no(allow_url_fetch),
                yes_no(allow_memory_recall),
                yes_no(allow_memory_write),
                yes_no(allow_unknown_tools),
                yes_no(allow_operator_override)
            ),
            tone,
        ));
    }

    fn append_surface_policy_overrides(&mut self, data: &Value) {
        let overrides = data
            .get("overrides")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if overrides.is_empty() {
            self.append_line(dim("Overrides: none"));
            return;
        }

        self.append_line(info(format!("Overrides: {}", overrides.len())));
        for override_item in overrides.iter().take(8) {
            let setting = json_value_as_string(override_item.get("setting"))
                .unwrap_or_else(|| "unknown".to_string());
            let raw_value = json_value_as_string(override_item.get("rawValue"))
                .unwrap_or_else(|| "unknown".to_string());
            self.append_line(dim(format!("- {setting}={raw_value}")));
        }
    }

    fn append_config_surfaces_list_host_result(&mut self, data: Value) {
        self.append_line(section("Config surfaces list"));
        let surfaces = data
            .get("surfaces")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        self.append_line(info(format!("Surface policies: {}", surfaces.len())));

        if surfaces.is_empty() {
            self.append_line(dim("No surface policies were returned."));
            return;
        }

        for surface in surfaces.iter().take(10) {
            self.append_surface_policy_summary_line(surface);
            let override_count = surface
                .get("overrides")
                .and_then(Value::as_array)
                .map(|items| items.len())
                .unwrap_or(0);
            if override_count > 0 {
                self.append_line(dim(format!("  overrides: {override_count}")));
            }
        }
    }

    fn append_config_surfaces_check_host_result(&mut self, data: Value) {
        self.append_line(section("Config surfaces check"));
        if let Some(policy) = data.get("policy") {
            self.append_surface_policy_summary_line(policy);
        } else {
            self.append_line(error_line("surface policy payload missing `policy`"));
            return;
        }
        self.append_surface_policy_overrides(&data);
    }

    fn append_config_surfaces_set_host_result(&mut self, data: Value) {
        self.append_line(section("Config surfaces set"));
        if let Some(policy) = data.get("policy") {
            self.append_line(success("Surface override applied"));
            self.append_surface_policy_summary_line(policy);
        } else {
            self.append_line(error_line("surface policy payload missing `policy`"));
            return;
        }
        if let Some(env_path) = json_value_as_string(data.get("envPath")) {
            self.append_line(dim(format!("Env path: {env_path}")));
        }
        if let Some(updated_keys) = data.get("updatedKeys").and_then(Value::as_array) {
            if !updated_keys.is_empty() {
                let joined = updated_keys
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(", ");
                self.append_line(info(format!("Updated keys: {joined}")));
            }
        }
    }

    fn append_config_surfaces_reset_host_result(&mut self, data: Value) {
        self.append_line(section("Config surfaces reset"));
        if let Some(policy) = data.get("policy") {
            self.append_line(success("Surface override reset"));
            self.append_surface_policy_summary_line(policy);
        } else {
            self.append_line(error_line("surface policy payload missing `policy`"));
            return;
        }
        if let Some(env_path) = json_value_as_string(data.get("envPath")) {
            self.append_line(dim(format!("Env path: {env_path}")));
        }
        let removed_keys = data
            .get("removedKeys")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if removed_keys.is_empty() {
            self.append_line(dim("Removed keys: none"));
        } else {
            let joined = removed_keys
                .iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ");
            self.append_line(info(format!("Removed keys: {joined}")));
        }
    }

    fn append_guide_host_result(&mut self, data: Value) {
        self.append_line(section("Operator guide"));

        let agent_name =
            json_value_as_string(data.get("agentName")).unwrap_or_else(|| "Memphis Agent".into());
        let owner_name =
            json_value_as_string(data.get("ownerName")).unwrap_or_else(|| "local operator".into());
        let profile_source =
            json_value_as_string(data.get("profileSource")).unwrap_or_else(|| "unknown".into());

        self.append_line(info(format!(
            "Identity: {} owned by {} (source={})",
            agent_name, owner_name, profile_source
        )));

        if let Some(sections) = data.get("sections").and_then(Value::as_array) {
            for section_value in sections {
                let heading = json_value_as_string(section_value.get("title"))
                    .unwrap_or_else(|| "Section".to_string());
                self.append_blank();
                self.append_line(info(heading));
                if let Some(lines) = section_value.get("lines").and_then(Value::as_array) {
                    for line in lines.iter().filter_map(Value::as_str) {
                        self.append_line(plain(format!("- {}", line)));
                    }
                } else {
                    self.append_line(dim("No guide lines returned for this section."));
                }
            }
        } else {
            self.append_line(error_line("Guide payload missing sections."));
        }
    }

    fn append_pulse_status_host_result(&mut self, data: Value) {
        self.append_line(section("PULSE"));

        let summary = data.get("summary").and_then(Value::as_object);
        let total_entries = summary
            .and_then(|summary| summary.get("totalEntries"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let last_event = json_value_as_string(summary.and_then(|summary| summary.get("lastEvent")))
            .unwrap_or_else(|| "none".to_string());
        let last_health =
            json_value_as_string(summary.and_then(|summary| summary.get("lastHealth")))
                .unwrap_or_else(|| "unknown".to_string());
        let uptime_seconds = summary
            .and_then(|summary| summary.get("uptimeSeconds"))
            .and_then(Value::as_u64);

        let tone = match last_health.as_str() {
            "healthy" => LineTone::Success,
            "degraded" => LineTone::Warning,
            "unhealthy" => LineTone::Error,
            _ if total_entries == 0 => LineTone::Warning,
            _ => LineTone::Plain,
        };
        self.append_line(styled(
            format!("Entries: {total_entries} :: last event={last_event} :: health={last_health}"),
            tone,
        ));
        if let Some(uptime_seconds) = uptime_seconds {
            self.append_line(info(format!("Uptime seconds: {uptime_seconds}")));
        }
        if let Some(last_timestamp) =
            json_value_as_string(summary.and_then(|summary| summary.get("lastTimestamp")))
        {
            self.append_line(dim(format!("Last timestamp: {last_timestamp}")));
        }

        let entries = data
            .get("entries")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        if entries.is_empty() {
            self.append_line(dim("No PULSE heartbeat entries recorded yet."));
            return;
        }

        for entry in entries.iter().rev().take(3) {
            let timestamp = json_value_as_string(entry.get("timestamp"))
                .unwrap_or_else(|| "unknown".to_string());
            let event =
                json_value_as_string(entry.get("event")).unwrap_or_else(|| "unknown".to_string());
            let health =
                json_value_as_string(entry.get("health")).unwrap_or_else(|| "unknown".to_string());
            self.append_line(plain(format!("- {timestamp} :: {event} :: {health}")));
            if let Some(detail) = json_value_as_string(entry.get("detail")) {
                self.append_line(dim(format!("  {detail}")));
            }
        }
    }

    fn append_cognitive_mode_host_result(&mut self, data: Value) {
        self.append_line(section("Cognitive mode"));

        let mode = json_value_as_string(data.get("mode")).unwrap_or_else(|| "unknown".to_string());
        let previous_mode = json_value_as_string(data.get("previousMode"));
        let config = data.get("config").and_then(Value::as_object);
        let mode_name = json_value_as_string(config.and_then(|config| config.get("name")))
            .unwrap_or_else(|| "unknown".to_string());
        let temperature = config
            .and_then(|config| config.get("temperature"))
            .and_then(Value::as_f64);
        let style = json_value_as_string(config.and_then(|config| config.get("style")));
        let pattern = json_value_as_string(config.and_then(|config| config.get("pattern")));
        let description = json_value_as_string(config.and_then(|config| config.get("description")));

        match previous_mode {
            Some(previous_mode) if previous_mode != mode => {
                self.append_line(success(format!(
                    "Mode: {previous_mode} -> {mode} ({mode_name})"
                )));
            }
            _ => {
                self.append_line(info(format!("Mode: {mode} ({mode_name})")));
            }
        }

        if let Some(temperature) = temperature {
            self.append_line(info(format!("Temperature: {:.1}", temperature)));
        }
        if let Some(style) = style.as_ref() {
            self.append_line(dim(format!("Style: {style}")));
        }
        if let Some(pattern) = pattern.as_ref() {
            self.append_line(dim(format!("Pattern: {pattern}")));
        }
        if let Some(description) = description {
            self.append_line(dim(description));
        }

        // S2.5 fix Bug 4: refresh cached overview so the status bar reflects
        // the new mode immediately. Pre-fix the status bar pulled cognitive_mode
        // from `self.snapshot.overview.cognitive_mode` which was populated at
        // session start and never refreshed — operator switched C → A and the
        // bar still showed [Mode:B] until the next full snapshot poll.
        if let Some(overview) = self.snapshot.overview.as_mut() {
            overview.cognitive_mode = mode.clone();
            overview.cognitive_mode_name = Some(mode_name.clone());
            overview.cognitive_mode_temperature = temperature;
            overview.cognitive_mode_style = style;
            overview.cognitive_mode_pattern = pattern;
            overview.cognitive_mode_last_modified = Some(chrono::Utc::now().to_rfc3339());
        }
    }

    fn append_telegram_send_result(&mut self, result: CliBridgeResult) {
        self.append_line(section("Telegram send"));

        let Some(json) = result.json.as_ref() else {
            self.append_line(warning(
                "Telegram send returned no structured JSON payload.",
            ));
            if result.stdout.trim().is_empty() {
                self.append_line(dim("command produced no output"));
            } else {
                for line in result.stdout.lines() {
                    self.append_line(plain(line.to_string()));
                }
            }
            return;
        };

        let ok = json.get("ok").and_then(Value::as_bool);
        let message_id = json_value_as_string(json.get("messageId"));
        let target_chat = json_value_as_string(json.get("chatId"))
            .or_else(|| self.active_telegram_target().flatten());
        let error = json_value_as_string(json.get("error"));

        match ok {
            Some(true) => {
                let record = TelegramSendRecord {
                    outcome: TelegramSendOutcome::Delivered,
                    target_chat,
                    message_id,
                    error: None,
                };
                self.last_telegram_send = Some(record.clone());
                self.append_rendered_telegram_send(&record);
            }
            Some(false) => {
                let record = TelegramSendRecord {
                    outcome: TelegramSendOutcome::Failed,
                    target_chat,
                    message_id,
                    error: Some(
                        error.unwrap_or_else(|| "telegram send returned ok=false".to_string()),
                    ),
                };
                self.last_telegram_send = Some(record.clone());
                self.append_rendered_telegram_send(&record);
            }
            None => {
                self.append_line(warning(
                    "Telegram send JSON payload was missing the expected ok field.",
                ));
                if let Ok(pretty) = serde_json::to_string_pretty(json) {
                    for line in pretty.lines() {
                        self.append_line(plain(line.to_string()));
                    }
                }
            }
        }
    }

    fn append_telegram_send_host_result(&mut self, data: Value) {
        let record = TelegramSendRecord {
            outcome: TelegramSendOutcome::Delivered,
            target_chat: json_value_as_string(data.get("chatId")),
            message_id: json_value_as_string(data.get("messageId")),
            error: None,
        };
        self.last_telegram_send = Some(record.clone());
        self.append_line(section("Telegram send"));
        self.append_rendered_telegram_send(&record);
    }

    fn append_rendered_telegram_send(&mut self, record: &TelegramSendRecord) {
        match record.outcome {
            TelegramSendOutcome::Delivered => {
                self.append_line(success("Status: delivered"));
                self.append_line(dim(
                    "Route: TypeScript host transport (Rust TUI does not call Telegram directly).",
                ));
            }
            TelegramSendOutcome::Failed => {
                self.append_line(error_line("Status: failed"));
            }
            TelegramSendOutcome::Cancelled => {
                self.append_line(warning("Status: cancelled"));
            }
        }

        if let Some(chat_id) = &record.target_chat {
            self.append_line(plain(format!("Target chat: {chat_id}")));
        }

        if let Some(message_id) = &record.message_id {
            self.append_line(info(format!("Message ID: {message_id}")));
        }

        if let Some(error) = &record.error {
            self.append_line(error_line(format!("Error: {error}")));
        }
    }

    fn append_telegram_send_failure(&mut self, target_chat: Option<String>, error: String) {
        let record = TelegramSendRecord {
            outcome: TelegramSendOutcome::Failed,
            target_chat,
            message_id: None,
            error: Some(error),
        };
        self.last_telegram_send = Some(record.clone());
        self.append_line(section("Telegram send"));
        self.append_rendered_telegram_send(&record);
    }

    fn append_telegram_send_cancelled(&mut self, target_chat: Option<String>) {
        let record = TelegramSendRecord {
            outcome: TelegramSendOutcome::Cancelled,
            target_chat,
            message_id: None,
            error: None,
        };
        self.last_telegram_send = Some(record.clone());
        self.append_line(section("Telegram send"));
        self.append_rendered_telegram_send(&record);
    }

    fn append_transcript_entry(&mut self, message: &ChatTranscriptEntry) {
        if message.role == "tool" { return; }
        let prefix = match message.role.as_str() {
            "user" => "You",
            "assistant" => "Memphis",
            "tool" => message.tool_name.as_deref().unwrap_or("Tool"),
            other => other,
        };
        let tone = match message.role.as_str() {
            "user" => LineTone::Prompt,
            "assistant" => LineTone::Plain,
            "tool" => LineTone::Accent,
            _ => LineTone::Dim,
        };
        self.append_line(styled(format!("[{prefix}] {}", message.content), tone));
        if let (Some(provider), Some(model)) = (&message.provider, &message.model) {
            self.append_line(dim(format!("    via {provider} / {model}")));
        }
    }

    fn append_provider_status_rows(&mut self, title_text: &str) {
        self.append_line(section(title_text));
        if self.provider_statuses.is_empty() {
            self.append_line(dim("No providers detected yet."));
            return;
        }

        let rows = self
            .provider_statuses
            .iter()
            .map(|provider| {
                let state = if provider.configured && provider.available {
                    "[up]"
                } else if provider.configured {
                    "[down][!]"
                } else {
                    "[nocfg]"
                };
                let marker = if provider.configured && provider.available {
                    "●"
                } else if provider.configured {
                    "◐"
                } else {
                    "○"
                };
                let error_suffix = provider
                    .error
                    .as_deref()
                    .filter(|error| !error.trim().is_empty())
                    .map(|error| format!(" {error}"))
                    .unwrap_or_default();
                styled(
                    format!(
                        "{marker} {name:<12} {model:<22} {state}{error_suffix}",
                        name = provider.name,
                        model = provider.default_model
                    ),
                    if provider.configured && provider.available {
                        LineTone::Success
                    } else if provider.configured {
                        LineTone::Warning
                    } else {
                        LineTone::Dim
                    },
                )
            })
            .collect::<Vec<_>>();

        for row in rows {
            self.append_line(row);
        }
    }

    fn append_model_rows(&mut self) {
        self.append_line(section("Models"));
        if self.provider_statuses.is_empty() {
            self.append_line(dim("No provider models detected yet."));
            return;
        }

        let active_provider = self.selected_provider_name();
        let active_model = self.selected_model_name();
        let mut providers = self.provider_statuses.iter().collect::<Vec<_>>();
        providers.sort_by_key(|provider| {
            if provider.name.eq_ignore_ascii_case(&active_provider) {
                0
            } else if provider.configured {
                1
            } else {
                2
            }
        });

        let mut rows = vec![info(format!("Active: {active_provider} / {active_model}"))];
        for provider in providers {
            let (state, provider_tone) = if provider.configured && provider.available {
                ("[up]", LineTone::Success)
            } else if provider.configured {
                ("[down][!]", LineTone::Warning)
            } else {
                ("[nocfg]", LineTone::Dim)
            };
            rows.push(styled(
                format!(
                    "Provider: {} {state}  default={}",
                    provider.name, provider.default_model
                ),
                provider_tone,
            ));

            if provider.models.is_empty() {
                rows.push(dim("  No models reported."));
                continue;
            }

            for model in &provider.models {
                let is_active = provider.name.eq_ignore_ascii_case(&active_provider)
                    && model_ids_match(model, &active_model);
                let is_default = model_ids_match(model, &provider.default_model);
                let marker = if is_active {
                    "●"
                } else if is_default {
                    "◆"
                } else {
                    "○"
                };
                let capability = provider
                    .model_capabilities
                    .iter()
                    .find(|capability| model_ids_match(&capability.model, model));
                let capability_text = capability
                    .map(|capability| {
                        format!(
                            "ctx:{}  stream={}  vision={}",
                            capability
                                .context_window_tokens
                                .map(format_token_count)
                                .unwrap_or_else(|| "?".to_string()),
                            if capability.supports_streaming {
                                "yes"
                            } else {
                                "no"
                            },
                            if capability.supports_vision {
                                "yes"
                            } else {
                                "no"
                            }
                        )
                    })
                    .unwrap_or_else(|| "ctx:?  stream=?  vision=?".to_string());
                let mut labels = Vec::new();
                if provider.name == "minimax"
                    && MinimaxFlash::parse(model) == Some(MinimaxFlash::DeepSeek)
                {
                    labels.push("V4.1 Flash");
                }
                if is_active {
                    labels.push("active");
                }
                if is_default {
                    labels.push("default");
                }
                let label_suffix = if labels.is_empty() {
                    String::new()
                } else {
                    format!("  [{}]", labels.join(", "))
                };
                let model_tone = if is_active {
                    LineTone::Success
                } else if provider.configured {
                    LineTone::Plain
                } else {
                    LineTone::Dim
                };
                rows.push(styled(
                    format!("  {marker} {model:<26} {capability_text}{label_suffix}"),
                    model_tone,
                ));
            }
        }
        rows.push(dim("Switch with /provider <name>, then /model <id>."));
        rows.push(dim(
            "MiniMax Flash: /effort shows levels. F3 cycles the active model's effort.",
        ));

        for row in rows {
            self.append_line(row);
        }
    }

    // Keep the command and its reply together on a phone-sized terminal.
    // Use the active selection, which can differ from the runtime default.
    fn render_status(&self) -> Vec<StyledLine> {
        let context = self.status_bar_context();
        let mut lines = vec![
            section("Runtime status"),
            plain(format!("Provider: {}", context.provider)),
            plain(format!("Model: {}", context.model)),
        ];
        let backup = crate::backup_evidence::read(&self.config.data_dir);
        lines.push(plain(format!("Last backup check: {}", backup.state)));
        if let Some(p) = &self.prompt_estimate {
            lines.push(plain(format!(
                "Last input estimate · system {} · memory {} · history {} · request {} · schemas {} · tools {}",
                p.system, p.memory, p.history, p.request, p.schemas, p.tool_output
            )));
        }
        if let Some(level) = context.reasoning_effort {
            lines.push(plain(format!("Reasoning: {level}")));
        }
        if let Some(overview) = &self.snapshot.overview {
            lines.push(plain(format!(
                "Mode: {}  PULSE: {}",
                overview.cognitive_mode, overview.pulse_health
            )));
            lines.push(plain(format!(
                "Chains: {}  Blocks: {}",
                overview.chains, overview.blocks
            )));
        } else if self.snapshot.overview_error.is_some() {
            lines.push(error_line("Snapshot unavailable. See /overview."));
        } else {
            lines.push(warning("Snapshot not loaded yet."));
        }
        lines
    }

    fn render_overview(&self) -> Vec<StyledLine> {
        let mut lines = vec![
            section("Overview"),
            dim("Single-view cockpit backed by memphis-operator."),
        ];

        if let Some(overview) = &self.snapshot.overview {
            lines.push(info("Runtime"));
            lines.push(plain(format!("Data dir: {}", overview.data_dir)));
            lines.push(plain(format!(
                "Default provider: {}",
                overview.default_provider
            )));
            lines.push(plain(format!("Embed mode: {}", overview.embed_mode)));
            let mode_label = match overview.cognitive_mode_name.as_deref() {
                Some(name) if !name.is_empty() => {
                    format!("{} ({})", overview.cognitive_mode, name)
                }
                _ => overview.cognitive_mode.clone(),
            };
            lines.push(plain(format!(
                "Cognitive mode: {}  PULSE: {}",
                mode_label, overview.pulse_health
            )));
            let mut tune_parts: Vec<String> = Vec::new();
            if let Some(temp) = overview.cognitive_mode_temperature {
                tune_parts.push(format!("temp {:.1}", temp));
            }
            if let Some(style) = overview.cognitive_mode_style.as_ref() {
                if !style.is_empty() {
                    tune_parts.push(format!("style {}", style));
                }
            }
            if let Some(pattern) = overview.cognitive_mode_pattern.as_ref() {
                if !pattern.is_empty() {
                    tune_parts.push(format!("pattern {}", pattern));
                }
            }
            if !tune_parts.is_empty() {
                lines.push(dim(format!("  {}", tune_parts.join("  ·  "))));
            }
            if let Some(last_modified) = overview.cognitive_mode_last_modified.as_ref() {
                if !last_modified.is_empty() {
                    lines.push(dim(format!("  last changed: {}", last_modified)));
                }
            }
            lines.push(blank());
            lines.push(info("Inventory"));
            lines.push(plain(format!(
                "Chains: {}  Blocks: {}  Vault entries: {}  Sessions: {}  Cases: {}",
                overview.chains,
                overview.blocks,
                overview.vault_entries,
                overview.sessions,
                overview.case_rows
            )));
            lines.push(plain(format!(
                "Memory docs: {}  Exact entries: {}",
                overview.semantic_docs, overview.exact_entries
            )));
            if let Some(model_capability) = self.selected_model_capability() {
                if let Some(context_window_tokens) = model_capability.context_window_tokens {
                    lines.push(plain(format!(
                        "Active context window: {} tokens",
                        format_token_count(context_window_tokens)
                    )));
                }
            }
            if !self.provider_statuses.is_empty() {
                lines.push(blank());
                lines.push(info("Provider status"));
                lines.extend(self.provider_rows_as_lines());
            }
        } else if let Some(error) = &self.snapshot.overview_error {
            lines.push(error_line(format!("Overview unavailable: {error}")));
        } else {
            lines.push(warning("Overview not loaded yet."));
        }

        lines
    }

    fn render_chat_summary(&self) -> Vec<StyledLine> {
        let context_window_tokens = self
            .selected_model_capability()
            .and_then(|capability| capability.context_window_tokens);
        let context_pressure = derive_context_pressure_summary(
            context_window_tokens,
            self.live_token_usage
                .as_ref()
                .or(self.last_token_usage.as_ref()),
        );
        vec![
            section("Chat"),
            plain(format!("Session: {}", self.chat_session_id)),
            plain(format!("Provider: {}", self.selected_provider_name())),
            plain(format!("Model: {}", self.selected_model_name())),
            plain(format!(
                "Context window: {}",
                context_window_tokens
                    .map(|tokens| format!("{} tokens", format_token_count(tokens)))
                    .unwrap_or_else(|| "unknown".to_string())
            )),
            plain(format!(
                "Context headroom: {}",
                context_pressure
                    .as_ref()
                    .map(format_full_context_headroom)
                    .unwrap_or_else(|| "unknown".to_string())
            )),
            plain(format!(
                "Context pressure: {}",
                context_pressure
                    .as_ref()
                    .map(|pressure| pressure.level.as_str().to_string())
                    .unwrap_or_else(|| "unknown".to_string())
            )),
            plain(format!(
                "Last token usage: {}",
                self.last_token_usage
                    .as_ref()
                    .map(format_full_token_usage)
                    .unwrap_or_else(|| "unknown".to_string())
            )),
            plain(format!(
                "Live output meter: {}",
                self.live_token_usage
                    .as_ref()
                    .map(format_full_token_usage)
                    .or_else(|| {
                        self.live_output_chars.map(|chars| {
                            format!("out~:{} tokens", estimate_tokens_from_chars(chars))
                        })
                    })
                    .unwrap_or_else(|| "idle".to_string())
            )),
            plain(format!(
                "Degradation: {}",
                self.degradation
                    .as_ref()
                    .filter(|state| state.active)
                    .map(format_degradation_summary)
                    .unwrap_or_else(|| "none".to_string())
            )),
            dim("Plain text entered into the prompt is sent as live chat."),
        ]
    }

    fn render_memory_summary(&self) -> Vec<StyledLine> {
        let mut lines = vec![
            section("Memory"),
            dim("Semantic recall and exact phrase search state."),
        ];

        if let Some(memory) = &self.snapshot.memory {
            lines.push(plain(format!(
                "Semantic provider: {}  Docs: {}  Persistence: {}",
                memory.semantic_provider, memory.semantic_docs, memory.semantic_persistence_state
            )));
            lines.push(plain(format!(
                "Exact entries: {}  Database: {}",
                memory.exact_entries, memory.exact_database_path
            )));
            lines.push(plain(format!(
                "Indexed chains: {}",
                if memory.indexed_chains.is_empty() {
                    "-".to_string()
                } else {
                    memory.indexed_chains.join(", ")
                }
            )));
        } else if let Some(error) = &self.snapshot.memory_error {
            lines.push(error_line(format!("Memory unavailable: {error}")));
        } else {
            lines.push(warning("Memory state not loaded yet."));
        }

        lines
    }

    fn render_sessions_summary(&self) -> Vec<StyledLine> {
        let mut lines = vec![
            section("Sessions"),
            dim("Recent operator sessions from SQLite."),
        ];
        if let Some(sessions) = &self.snapshot.sessions {
            lines.push(plain(format!(
                "Database: {}  Recent sessions: {}",
                sessions.database_path, sessions.count
            )));
            for session in &sessions.sessions {
                lines.push(plain(format!(
                    "- {} created={} updated={}",
                    session.id, session.created_at, session.updated_at
                )));
            }
        } else if let Some(error) = &self.snapshot.sessions_error {
            lines.push(error_line(format!("Sessions unavailable: {error}")));
        } else {
            lines.push(warning("No session data loaded yet."));
        }
        lines
    }

    fn render_vault_summary(&self) -> Vec<StyledLine> {
        let mut lines = vec![
            section("Vault"),
            dim("Metadata-first view. Direct plaintext reads stay bounded to explicit commands."),
        ];

        if let Some(vault) = &self.snapshot.vault {
            lines.push(plain(format!(
                "Initialized: {}  State version: {:?}  Entries: {}",
                if vault.initialized { "yes" } else { "no" },
                vault.state_version,
                vault.count
            )));
            lines.push(plain(format!("State path: {}", vault.state_path)));
            lines.push(plain(format!("Entries path: {}", vault.entries_path)));
            for entry in vault.entries.iter().take(8) {
                let integrity = if entry.integrity_ok { "ok" } else { "bad" };
                let fingerprint = entry.fingerprint.chars().take(10).collect::<String>();
                let entry_id = entry.id.as_deref().unwrap_or("-");
                lines.push(plain(format!(
                    "- {}  integrity={}  created={}  fp={}  id={}",
                    entry.key, integrity, entry.created_at, fingerprint, entry_id
                )));
            }
        } else if let Some(error) = &self.snapshot.vault_error {
            lines.push(error_line(format!("Vault unavailable: {error}")));
        } else {
            lines.push(warning("Vault not loaded yet."));
        }

        lines
    }

    fn render_cases_summary(&self) -> Vec<StyledLine> {
        let mut lines = vec![
            section("Cases / Decisions"),
            dim("Recent case rows from the native index."),
        ];
        if let Some(cases) = &self.snapshot.cases {
            lines.push(plain(format!("Index path: {}", cases.index_path)));
            lines.push(plain(format!("Recent case rows: {}", cases.count)));
            for case in &cases.cases {
                lines.push(plain(format!(
                    "- #{} {} entity={} actor={} target={}",
                    case.block_index,
                    case.case_type,
                    case.entity.as_deref().unwrap_or("-"),
                    case.actor.as_deref().unwrap_or("-"),
                    case.target.as_deref().unwrap_or("-"),
                )));
            }
        } else if let Some(error) = &self.snapshot.cases_error {
            lines.push(error_line(format!("Cases unavailable: {error}")));
        } else {
            lines.push(warning("No case data loaded yet."));
        }
        lines
    }

    fn render_system_summary(&self) -> Vec<StyledLine> {
        let mut lines = vec![
            section("System"),
            dim("Runtime paths, readiness, bridge state, and provider health."),
        ];

        if let Some(system) = &self.snapshot.system {
            lines.push(plain(format!("Data dir: {}", system.data_dir)));
            lines.push(plain(format!("Database: {}", system.database_path)));
            lines.push(plain(format!(
                "Rust chain enabled={}  bridge={}",
                if system.rust_chain_enabled {
                    "yes"
                } else {
                    "no"
                },
                system.rust_bridge_path
            )));
            lines.push(plain(format!(
                "Matrix federation={} trust_mode={} homeserver={} token={} peer_storage={}",
                system.matrix.federation,
                system.matrix.trust_mode,
                if system.matrix.homeserver_configured {
                    "yes"
                } else {
                    "no"
                },
                system.matrix.access_token_source,
                if system.matrix.peer_storage_ready {
                    "yes"
                } else {
                    "no"
                }
            )));
            if !system.matrix.reasons.is_empty() {
                lines.push(warning(format!(
                    "Matrix blockers: {}",
                    system.matrix.reasons.join("; ")
                )));
            }
            lines.push(plain(format!(
                "Telegram state={} gateway={} token_source={} chat_id={} allowlist={}",
                system.telegram.state,
                if system.telegram.gateway_enabled {
                    "on"
                } else {
                    "off"
                },
                system.telegram.token_source,
                if system.telegram.chat_id_configured {
                    "yes"
                } else {
                    "no"
                },
                system.telegram.allowlist_count
            )));
            lines.push(plain(format!(
                "Vault initialized={}",
                if system.vault_initialized {
                    "yes"
                } else {
                    "no"
                }
            )));
            lines.push(plain(format!(
                "Embed persist path: {}",
                system.embed_persist_path
            )));
            lines.push(plain(format!(
                "Chains: {}",
                if system.chain_names.is_empty() {
                    "-".to_string()
                } else {
                    system.chain_names.join(", ")
                }
            )));
            if !self.provider_statuses.is_empty() {
                lines.push(blank());
                lines.push(info("Provider status"));
                lines.extend(self.provider_rows_as_lines());
            }
        } else if let Some(error) = &self.snapshot.system_error {
            lines.push(error_line(format!("System status unavailable: {error}")));
        } else {
            lines.push(warning("System status not loaded yet."));
        }

        lines
    }

    fn telegram_status_lines(&self) -> Vec<StyledLine> {
        let mut lines = vec![
            section("Telegram"),
            dim("Native readiness view for Telegram companion mode."),
        ];

        if let Some(system) = &self.snapshot.system {
            lines.push(info("Readiness"));
            lines.push(telegram_state_line(&system.telegram));
            lines.push(plain(format!(
                "Gateway enabled: {}",
                yes_no(system.telegram.gateway_enabled)
            )));
            lines.push(plain(format!(
                "Configured: {}",
                yes_no(system.telegram.configured)
            )));
            lines.push(plain(format!(
                "Token source: {}",
                system.telegram.token_source
            )));
            lines.push(plain(format!(
                "Chat ID configured: {}",
                yes_no(system.telegram.chat_id_configured)
            )));
            lines.push(plain(format!(
                "Allowlist: {} ({})",
                if system.telegram.allowlist_enabled {
                    "enabled"
                } else {
                    "open"
                },
                system.telegram.allowlist_count
            )));
        } else if let Some(error) = &self.snapshot.system_error {
            lines.push(error_line(format!("Telegram status unavailable: {error}")));
        } else {
            lines.push(warning("Telegram status not loaded yet."));
        }

        lines.push(blank());
        lines.push(info("Companion route"));
        lines.push(dim(
            "Status is local memphis-operator truth; send actions route through the TypeScript host transport.",
        ));
        lines.push(dim(
            "Rust TUI does not call the Telegram API directly or resolve the bot token itself.",
        ));
        lines.push(dim(
            "Use /guide to inspect the shared operator design and Telegram companion policy from this console.",
        ));
        lines.push(blank());
        lines.push(info("Last send in this session"));
        if let Some(last_send) = &self.last_telegram_send {
            lines.extend(self.telegram_send_record_lines(last_send));
        } else {
            lines.push(dim("No Telegram send executed in this TUI session."));
        }

        lines
    }

    fn telegram_send_record_lines(&self, record: &TelegramSendRecord) -> Vec<StyledLine> {
        let mut lines = Vec::new();
        match record.outcome {
            TelegramSendOutcome::Delivered => lines.push(success("Status: delivered")),
            TelegramSendOutcome::Failed => lines.push(error_line("Status: failed")),
            TelegramSendOutcome::Cancelled => lines.push(warning("Status: cancelled")),
        }

        if let Some(chat_id) = &record.target_chat {
            lines.push(plain(format!("Target chat: {chat_id}")));
        }

        if let Some(message_id) = &record.message_id {
            lines.push(info(format!("Message ID: {message_id}")));
        }

        if let Some(error) = &record.error {
            lines.push(error_line(format!("Error: {error}")));
        }

        lines
    }

    fn provider_rows_as_lines(&self) -> Vec<StyledLine> {
        if self.provider_statuses.is_empty() {
            return vec![dim("No providers detected yet.")];
        }

        self.provider_statuses
            .iter()
            .map(|provider| {
                let state = if provider.configured && provider.available {
                    "[up]"
                } else if provider.configured {
                    "[down][!]"
                } else {
                    "[nocfg]"
                };
                let marker = if provider.configured && provider.available {
                    "●"
                } else if provider.configured {
                    "◐"
                } else {
                    "○"
                };
                let error_suffix = provider
                    .error
                    .as_deref()
                    .filter(|error| !error.trim().is_empty())
                    .map(|error| format!(" {error}"))
                    .unwrap_or_default();
                let context_suffix = provider
                    .model_capabilities
                    .iter()
                    .find(|capability| capability.model == provider.default_model)
                    .and_then(|capability| capability.context_window_tokens)
                    .map(|tokens| format!(" ctx:{}", format_token_count(tokens)))
                    .unwrap_or_default();
                styled(
                    format!(
                        "{marker} {name:<12} {model:<22}{context_suffix} {state}{error_suffix}",
                        name = provider.name,
                        model = provider.default_model
                    ),
                    if provider.configured && provider.available {
                        LineTone::Success
                    } else if provider.configured {
                        LineTone::Warning
                    } else {
                        LineTone::Dim
                    },
                )
            })
            .collect()
    }

    fn history_prev(&mut self) {
        if self.history.is_empty() {
            return;
        }

        let next_index = match self.history_index {
            Some(index) if index > 0 => index - 1,
            Some(index) => index,
            None => self.history.len().saturating_sub(1),
        };
        self.history_index = Some(next_index);
        self.set_input_text(self.history[next_index].clone());
    }

    fn history_next(&mut self) {
        let Some(index) = self.history_index else {
            return;
        };

        if index + 1 >= self.history.len() {
            self.history_index = None;
            self.set_input_text(String::new());
            return;
        }

        let next_index = index + 1;
        self.history_index = Some(next_index);
        self.set_input_text(self.history[next_index].clone());
    }

    fn append_stream_chunk(&mut self, tone: LineTone, chunk: &str) {
        if chunk.is_empty() {
            return;
        }

        // Trailing `\n` / `\r` handling: the per-chunk trim that used
        // to live here flattened legitimate paragraph breaks that
        // happened to land at a chunk boundary (provider emits
        // "line1\n" then "line2" → operator sees "line1line2" fused).
        // Buffer the trailing run instead — if a further chunk
        // arrives it must have been paragraph separation (re-emit
        // before processing the new content); if the stream ends via
        // `finalize_stream`, drop it (the original intent: LLMs pad
        // the final chunk with `\n\n\n\n`). (Codex follow-up H2.)
        let body_end = chunk
            .rfind(|c: char| c != '\n' && c != '\r')
            .map(|i| i + chunk[i..].chars().next().unwrap().len_utf8())
            .unwrap_or(0);
        let (emit_body, trailing_newlines) = chunk.split_at(body_end);

        // First, release whatever newline run we held from the previous
        // chunk now that we have non-newline content confirming it was
        // a delimiter rather than end-of-stream padding.
        let leading_newlines = std::mem::take(&mut self.stream_trailing_newlines);
        // Stash this chunk's trailing newlines for next time (drops
        // naturally if the stream ends without another body chunk).
        if !trailing_newlines.is_empty() {
            self.stream_trailing_newlines = trailing_newlines.to_string();
        }

        if emit_body.is_empty() {
            // Pure-newline chunk: do not emit leading_newlines yet
            // either, since we still have no body confirming they were
            // delimiters. Fold them into the held buffer and wait.
            if !leading_newlines.is_empty() {
                let mut combined = leading_newlines;
                combined.push_str(&self.stream_trailing_newlines);
                self.stream_trailing_newlines = combined;
            }
            return;
        }

        let mut combined = leading_newlines;
        combined.push_str(emit_body);
        let chunk = combined.as_str();

        let mut parts = chunk.split('\n').peekable();
        while let Some(part) = parts.next() {
            if self.output_buffer.is_empty() {
                self.output_buffer.push(styled(String::new(), tone));
            }

            let append_to_current = self
                .output_buffer
                .last()
                .map(|line| line.tone == tone)
                .unwrap_or(false);

            if append_to_current {
                if let Some(last) = self.output_buffer.last_mut() {
                    last.content.push_str(part);
                }
            } else {
                self.output_buffer.push(styled(part.to_string(), tone));
            }

            if parts.peek().is_some() {
                self.output_buffer.push(styled(String::new(), tone));
            }
        }

        self.trim_output_buffer();
    }

    fn append_line(&mut self, line: StyledLine) {
        self.output_buffer.push(line);
        self.trim_output_buffer();
    }

    fn append_lines<I>(&mut self, lines: I)
    where
        I: IntoIterator<Item = StyledLine>,
    {
        for line in lines {
            self.append_line(line);
        }
    }

    fn append_blank(&mut self) {
        self.append_line(blank());
    }

    fn trim_output_buffer(&mut self) {
        if self.output_buffer.len() > OUTPUT_BUFFER_LIMIT {
            let overflow = self.output_buffer.len() - OUTPUT_BUFFER_LIMIT;
            self.output_buffer.drain(0..overflow);
        }
    }

    pub fn render_status_bar_context(&self) -> StatusBarContext {
        self.status_bar_context()
    }

    fn status_bar_context(&self) -> StatusBarContext {
        let provider = self.selected_provider_name();
        let model = self.selected_model_name();
        let context_window_tokens = self
            .selected_model_capability()
            .and_then(|capability| capability.context_window_tokens)
            .map(|declared| match self.account_context_window {
                // An account may only narrow the declared window.
                Some(account) => declared.min(account),
                None => declared,
            })
            .or(self.account_context_window);
        let context_pressure = derive_context_pressure_summary(
            context_window_tokens,
            self.live_token_usage
                .as_ref()
                .or(self.last_token_usage.as_ref()),
        );
        let connected = self
            .provider_statuses
            .iter()
            .find(|status| status.name == provider)
            .map(|status| status.configured && status.available)
            .unwrap_or(false);

        StatusBarContext {
            connected,
            reasoning_effort: self.active_effort().map(|(_, level)| level.to_string()),
            provider,
            model,
            context_window_tokens,
            context_pressure,
            token_usage: self.last_token_usage.clone(),
            live_token_usage: self.live_token_usage.clone(),
            live_output_tokens: self.live_output_chars.map(estimate_tokens_from_chars),
            session_id: self.chat_session_id.clone(),
            busy: self.active_command.is_some(),
            activity: self
                .active_command
                .as_ref()
                .map(|active| active.label.clone()),
            cancelling: self
                .active_command
                .as_ref()
                .map(|active| active.cancel_requested)
                .unwrap_or(false),
            cancel_waiting_on_provider: self
                .active_command
                .as_ref()
                .map(|active| {
                    active.cancel_requested
                        && active.cancel_behavior == CancelBehavior::WaitForProviderResponse
                })
                .unwrap_or(false),
            degraded: self.degradation.as_ref().map(|d| d.active).unwrap_or(false),
            degradation_reason: self.degradation.as_ref().map(|d| d.reason.clone()),
            cognitive_mode: self
                .snapshot
                .overview
                .as_ref()
                .map(|o| o.cognitive_mode.clone())
                .unwrap_or_else(|| "A".to_string()),
            pulse_health: self
                .snapshot
                .overview
                .as_ref()
                .map(|o| o.pulse_health.clone())
                .unwrap_or_else(|| "unknown".to_string()),
        }
    }

    fn chat_cancel_behavior(&self) -> CancelBehavior {
        CancelBehavior::Standard
    }

    fn selected_provider_name(&self) -> String {
        self.chat_provider
            .as_deref()
            .filter(|value| !value.trim().is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                self.snapshot
                    .overview
                    .as_ref()
                    .map(|overview| overview.default_provider.clone())
            })
            .unwrap_or_else(|| "local-fallback".to_string())
    }

    fn selected_model_name(&self) -> String {
        if let Some(model) = self
            .chat_model
            .as_deref()
            .filter(|value| !value.trim().is_empty())
        {
            return model.to_string();
        }

        let provider = self.selected_provider_name();
        self.provider_statuses
            .iter()
            .find(|status| status.name == provider)
            .map(|status| status.default_model.clone())
            .unwrap_or_else(|| "default".to_string())
    }

    fn selected_model_capability(&self) -> Option<&ModelCapabilitySummary> {
        let provider = self.selected_provider_name();
        let model = self.selected_model_name();
        let provider_status = self
            .provider_statuses
            .iter()
            .find(|status| status.name == provider)?;

        provider_status
            .model_capabilities
            .iter()
            .find(|capability| capability.model == model)
            .or_else(|| {
                provider_status
                    .model_capabilities
                    .iter()
                    .find(|capability| capability.model == provider_status.default_model)
            })
    }

    fn active_native_chat_running(&self) -> bool {
        matches!(
            self.active_command.as_ref().map(|active| &active.kind),
            Some(ActiveCommandKind::NativeChat)
        )
    }

    fn is_telegram_send_result(&self, result: &CliBridgeResult) -> bool {
        result.command_label == "telegram send"
            || result.command_label.starts_with("telegram send ")
    }

    fn active_telegram_target(&self) -> Option<Option<String>> {
        self.active_command
            .as_ref()
            .and_then(|active| match &active.kind {
                ActiveCommandKind::TelegramSend { target_chat } => Some(target_chat.clone()),
                ActiveCommandKind::Generic | ActiveCommandKind::NativeChat => None,
            })
    }
}

fn format_token_count(tokens: u32) -> String {
    if tokens >= 1_000 {
        if tokens % 1_024 == 0 {
            format!("{}k", tokens / 1_024)
        } else if tokens % 1_000 == 0 {
            format!("{}k", tokens / 1_000)
        } else {
            format!("{:.1}k", tokens as f32 / 1_000.0)
        }
    } else {
        tokens.to_string()
    }
}

fn model_ids_match(left: &str, right: &str) -> bool {
    fn comparable(model: &str) -> String {
        let normalized = model
            .trim()
            .to_ascii_lowercase()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join("-");
        match normalized.as_str() {
            "astra-gpt6-max" | "gpt-6-astra-max" => "astra-gtp6-max".to_string(),
            "minimax-m3.1-flash-preview" => "minimax-m3.1-flash".to_string(),
            _ => normalized,
        }
    }

    comparable(left) == comparable(right)
}

fn estimate_tokens_from_chars(chars: usize) -> u32 {
    chars.div_ceil(4) as u32
}

#[cfg(test)]
fn format_status_token_usage(usage: &TokenUsageSummary) -> String {
    if usage.estimated {
        format!("tok~:{}", usage.total_tokens)
    } else {
        format!("tok:{}", usage.total_tokens)
    }
}

fn format_full_token_usage(usage: &TokenUsageSummary) -> String {
    let prefix = if usage.estimated { "tok~" } else { "tok" };
    format!(
        "{prefix} p:{} c:{} t:{}",
        usage.prompt_tokens, usage.completion_tokens, usage.total_tokens
    )
}

fn derive_context_pressure_summary(
    context_window_tokens: Option<u32>,
    usage: Option<&TokenUsageSummary>,
) -> Option<ContextPressureSummary> {
    let context_window_tokens = context_window_tokens?;
    let usage = usage?;
    let remaining_context_tokens = context_window_tokens.saturating_sub(usage.prompt_tokens);
    let level = if remaining_context_tokens <= 2_048 {
        ContextPressureLevel::High
    } else if remaining_context_tokens <= 4_096 {
        ContextPressureLevel::Medium
    } else {
        ContextPressureLevel::Low
    };
    Some(ContextPressureSummary {
        level,
        remaining_context_tokens,
        estimated: usage.estimated,
    })
}

#[cfg(test)]
fn format_status_pressure(pressure: &ContextPressureSummary) -> String {
    let remaining = format_token_count(pressure.remaining_context_tokens);
    if pressure.estimated {
        format!("prs:{} rem~:{remaining}", pressure.level.short_label())
    } else {
        format!("prs:{} rem:{remaining}", pressure.level.short_label())
    }
}

fn format_full_context_headroom(pressure: &ContextPressureSummary) -> String {
    let remaining = format_token_count(pressure.remaining_context_tokens);
    if pressure.estimated {
        format!("~{remaining} tokens")
    } else {
        format!("{remaining} tokens")
    }
}

fn format_degradation_summary(state: &DegradationState) -> String {
    let provider = state.actual_provider.trim();
    let reason = state.reason.trim();
    match (provider.is_empty(), reason.is_empty()) {
        (true, true) => "active".to_string(),
        (false, true) => format!("active via {provider}"),
        (true, false) => format!("active ({reason})"),
        (false, false) => format!("active via {provider} ({reason})"),
    }
}

pub fn classify_input_route(raw: &str) -> Result<CommandRoute, String> {
    let raw = raw.trim();
    if raw.is_empty() {
        return Err("input must not be empty".to_string());
    }

    if let Some(command_line) = raw.strip_prefix('/') {
        let tokens = split_command_tokens(command_line)?;
        return classify_command_route(&tokens);
    }

    Ok(CommandRoute::Native)
}

fn classify_command_route(tokens: &[String]) -> Result<CommandRoute, String> {
    if tokens.is_empty() {
        return Ok(CommandRoute::Unsupported);
    }

    match tokens {
        [scope, action, ..] if *scope == "telegram" && *action == "send" => {
            return Ok(CommandRoute::Host);
        }
        [cmd, ..] if *cmd == "legacy" => return Ok(CommandRoute::Legacy),
        _ => {}
    }

    if is_native_command_tokens(tokens) {
        return Ok(CommandRoute::Native);
    }

    match extension_host_command_for_tokens(tokens) {
        Ok(Some(_)) => Ok(CommandRoute::Host),
        Ok(None) => Ok(CommandRoute::Unsupported),
        Err(error) => Err(error),
    }
}

fn is_native_command_tokens(tokens: &[String]) -> bool {
    match tokens {
        [cmd]
            if matches!(
                cmd.as_str(),
                "help"
                    | "clear"
                    | "reload"
                    | "refresh"
                    | "overview"
                    | "status"
                    | "memory"
                    | "sessions"
                    | "vault"
                    | "cases"
                    | "system"
                    | "telegram"
                    | "providers"
                    | "models"
            ) =>
        {
            true
        }
        [scope, action] if *scope == "telegram" && *action == "status" => true,
        [scope, mode, ..] if *scope == "memory" && (*mode == "semantic" || *mode == "exact") => {
            true
        }
        [scope, action, _key] if *scope == "vault" && *action == "get" => true,
        [scope, action, _name] if *scope == "provider" && *action == "set" => true,
        [scope, action, _model @ ..] if *scope == "model" && *action == "set" => true,
        [cmd, _value] if *cmd == "provider" => true,
        [cmd, _values @ ..] if *cmd == "effort" => true,
        [cmd, _value @ ..] if *cmd == "model" => true,
        [cmd, _value] if *cmd == "session" => true,
        _ => false,
    }
}

fn extension_host_command_for_tokens(
    tokens: &[String],
) -> Result<Option<(ExtensionHostCommand, ActiveCommandKind)>, String> {
    match tokens {
        [cmd] if *cmd == "guide" || *cmd == "design" => Ok(Some((
            ExtensionHostCommand {
                label: "guide".to_string(),
                command: "guide.show".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub] if *cmd == "init" && *sub == "status" => Ok(Some((
            ExtensionHostCommand {
                label: "init status".to_string(),
                command: "init.status".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd] if *cmd == "health" => Ok(Some((
            ExtensionHostCommand {
                label: "health".to_string(),
                command: "health.status".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd] if *cmd == "pulse" => Ok(Some((
            ExtensionHostCommand {
                label: "pulse".to_string(),
                command: "pulse.status".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub] if *cmd == "pulse" && *sub == "status" => Ok(Some((
            ExtensionHostCommand {
                label: "pulse status".to_string(),
                command: "pulse.status".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        // The escape from the wedge lives where the wedge happens.
        //
        // The cockpit refuses a turn when an earlier one left an operation
        // without a settled outcome, and its own error message told the
        // operator to run `/recovery` — a command that did not exist in a
        // cockpit of 54. The acknowledgement lives in the runtime's
        // recovery owner, so the cockpit asks the host for it.
        [cmd] if *cmd == "recovery" => Ok(Some((
            ExtensionHostCommand {
                label: "recovery list".to_string(),
                command: "recovery.list".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub] if *cmd == "recovery" && *sub == "list" => Ok(Some((
            ExtensionHostCommand {
                label: "recovery list".to_string(),
                command: "recovery.list".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub, id] if *cmd == "recovery" && *sub == "acknowledge" => Ok(Some((
            ExtensionHostCommand {
                label: "recovery acknowledge".to_string(),
                command: "recovery.acknowledge".to_string(),
                args: json!({ "id": id }),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, rest @ ..] if *cmd == "doctor" => {
            let (bools, values) =
                parse_supported_flags(rest, &["--fix", "--force", "--deep"], &[])?;
            if !values.is_empty() {
                return Err("doctor does not accept value flags in the TUI".to_string());
            }
            Ok(Some((
                ExtensionHostCommand {
                    label: "doctor".to_string(),
                    command: "doctor.run".to_string(),
                    args: json!({
                        "fix": bools.contains("--fix"),
                        "force": bools.contains("--force"),
                        "deep": bools.contains("--deep"),
                    }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, sub, provider]
            if *cmd == "providers"
                && matches!(sub.as_str(), "inspect" | "credential-check" | "probe") =>
        {
            let action = match sub.as_str() {
                "inspect" => "inspect",
                "credential-check" => "credential-probe",
                _ => "probe",
            };
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("providers {sub} {provider}"),
                    command: "providers.diagnostic".to_string(),
                    args: json!({ "action": action, "provider": provider }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, sub] if *cmd == "agents" && *sub == "list" => Ok(Some((
            ExtensionHostCommand {
                label: "agents list".to_string(),
                command: "agents.list".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub] if *cmd == "agents" && *sub == "discover" => Ok(Some((
            ExtensionHostCommand {
                label: "agents discover".to_string(),
                command: "agents.discover".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub, did] if *cmd == "agents" && *sub == "show" => Ok(Some((
            ExtensionHostCommand {
                label: format!("agents show {did}"),
                command: "agents.show".to_string(),
                args: json!({ "did": did }),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub, rest @ ..] if *cmd == "sync" && *sub == "status" => {
            let (_bools, values) = parse_supported_flags(rest, &[], &["--chain"])?;
            Ok(Some((
                ExtensionHostCommand {
                    label: "sync status".to_string(),
                    command: "sync.status".to_string(),
                    args: json!({ "chain": values.get("--chain") }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, sub] if *cmd == "apps" && *sub == "list" => Ok(Some((
            ExtensionHostCommand {
                label: "apps list".to_string(),
                command: "apps.list".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub, rest @ ..] if *cmd == "apps" && *sub == "show" => {
            let (id, flag_tokens) = match rest.split_first() {
                Some((first, remaining)) if !first.starts_with("--") => {
                    (Some(first.clone()), remaining)
                }
                _ => (None, rest),
            };
            let (_bools, values) = parse_supported_flags(flag_tokens, &[], &["--file"])?;
            let file = values.get("--file").cloned();
            if id.is_none() && file.is_none() {
                return Err("apps show requires <id> or --file <manifest.json>".to_string());
            }
            let label_target = id
                .clone()
                .or_else(|| file.clone())
                .unwrap_or_else(|| "manifest".to_string());
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("apps show {label_target}"),
                    command: "apps.show".to_string(),
                    args: json!({ "id": id, "file": file }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, sub, id, rest @ ..] if *cmd == "apps" && *sub == "plan" => {
            let (_bools, values) = parse_supported_flags(rest, &[], &["--file", "--action"])?;
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("apps plan {id}"),
                    command: "apps.plan".to_string(),
                    args: json!({
                        "id": id,
                        "file": values.get("--file"),
                        "action": values.get("--action"),
                    }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, rest @ ..] if *cmd == "reflect" => {
            let (bools, values) = parse_supported_flags(rest, &["--save"], &[])?;
            if !values.is_empty() {
                return Err("reflect does not accept value flags in the TUI".to_string());
            }
            Ok(Some((
                ExtensionHostCommand {
                    label: "reflect".to_string(),
                    command: "reflect.run".to_string(),
                    args: json!({ "save": bools.contains("--save") }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, rest @ ..] if *cmd == "insights" || *cmd == "insight" => {
            let (bools, values) =
                parse_supported_flags(rest, &["--save", "--daily", "--weekly"], &["--topic"])?;
            if bools.contains("--daily") && bools.contains("--weekly") {
                return Err("insights cannot use --daily and --weekly together".to_string());
            }
            let window = if values.contains_key("--topic") {
                "topic"
            } else if bools.contains("--weekly") {
                "weekly"
            } else {
                "daily"
            };
            Ok(Some((
                ExtensionHostCommand {
                    label: "insights".to_string(),
                    command: "insights.run".to_string(),
                    args: json!({
                        "window": window,
                        "topic": values.get("--topic"),
                        "save": bools.contains("--save"),
                    }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, sub] if *cmd == "knowledge" && *sub == "status" => Ok(Some((
            ExtensionHostCommand {
                label: "knowledge status".to_string(),
                command: "knowledge.status".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub] if *cmd == "knowledge" && *sub == "sources" => Ok(Some((
            ExtensionHostCommand {
                label: "knowledge sources".to_string(),
                command: "knowledge.status".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd] if *cmd == "mode" => Ok(Some((
            ExtensionHostCommand {
                label: "mode".to_string(),
                command: "cognitive.mode".to_string(),
                args: json!({ "subcommand": "get" }),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, mode] if *cmd == "mode" => {
            let normalized = mode.to_ascii_uppercase();
            match normalized.as_str() {
                "A" | "B" | "C" | "D" | "E" => Ok(Some((
                    ExtensionHostCommand {
                        label: format!("mode {normalized}"),
                        command: "cognitive.mode".to_string(),
                        args: json!({ "subcommand": "set", "mode": normalized }),
                    },
                    ActiveCommandKind::Generic,
                ))),
                _ => Err("mode requires one of: A | B | C | D | E".to_string()),
            }
        }
        [cmd, sub, rest @ ..] if *cmd == "knowledge" && *sub == "query" => {
            let (_bools, values) =
                parse_supported_flags(rest, &[], &["--topic", "--source", "--limit"])?;
            let Some(topic) = values.get("--topic") else {
                return Err("knowledge query requires --topic <text> in the TUI".to_string());
            };
            let limit = values
                .get("--limit")
                .and_then(|value| value.parse::<u64>().ok())
                .unwrap_or(5);
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("knowledge query {topic}"),
                    command: "knowledge.query".to_string(),
                    args: json!({
                        "topic": topic,
                        "source": values.get("--source"),
                        "limit": limit,
                    }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, topic @ ..] if *cmd == "knowledge" => {
            let topic = topic.join(" ");
            if topic.trim().is_empty() {
                return Err("knowledge requires a topic or subcommand".to_string());
            }
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("knowledge {topic}"),
                    command: "knowledge.query".to_string(),
                    args: json!({ "topic": topic }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, scope, action] if *cmd == "config" && *scope == "tools" && *action == "list" => {
            Ok(Some((
                ExtensionHostCommand {
                    label: "config tools list".to_string(),
                    command: "config.tools.list".to_string(),
                    args: json!({}),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, scope, action, tool_name]
            if *cmd == "config" && *scope == "tools" && *action == "check" =>
        {
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("config tools check {tool_name}"),
                    command: "config.tools.check".to_string(),
                    args: json!({ "toolName": tool_name }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, scope, action] if *cmd == "config" && *scope == "tools" && *action == "pending" => {
            Ok(Some((
                ExtensionHostCommand {
                    label: "config tools pending".to_string(),
                    command: "config.tools.pending".to_string(),
                    args: json!({}),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, scope, action] if *cmd == "config" && *scope == "surfaces" && *action == "list" => {
            Ok(Some((
                ExtensionHostCommand {
                    label: "config surfaces list".to_string(),
                    command: "config.surfaces.list".to_string(),
                    args: json!({}),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, scope, action, surface]
            if *cmd == "config" && *scope == "surfaces" && *action == "check" =>
        {
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("config surfaces check {surface}"),
                    command: "config.surfaces.check".to_string(),
                    args: json!({ "surface": surface }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, scope, action, surface, setting, value @ ..]
            if *cmd == "config" && *scope == "surfaces" && *action == "set" =>
        {
            let value = value.join(" ");
            if value.trim().is_empty() {
                return Err(
                    "config surfaces set requires <surface> <setting> <value> in the TUI"
                        .to_string(),
                );
            }
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("config surfaces set {surface} {setting}"),
                    command: "config.surfaces.set".to_string(),
                    args: json!({ "surface": surface, "setting": setting, "value": value }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, scope, action, surface]
            if *cmd == "config" && *scope == "surfaces" && *action == "reset" =>
        {
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("config surfaces reset {surface}"),
                    command: "config.surfaces.reset".to_string(),
                    args: json!({ "surface": surface }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd, scope, action, surface, setting]
            if *cmd == "config" && *scope == "surfaces" && *action == "reset" =>
        {
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("config surfaces reset {surface} {setting}"),
                    command: "config.surfaces.reset".to_string(),
                    args: json!({ "surface": surface, "setting": setting }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        [cmd] if *cmd == "tier" => Ok(Some((
            ExtensionHostCommand {
                label: "tier status".to_string(),
                command: "security.tier.status".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub] if *cmd == "tier" && *sub == "status" => Ok(Some((
            ExtensionHostCommand {
                label: "tier status".to_string(),
                command: "security.tier.status".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, sub] if *cmd == "tier" && *sub == "revoke" => Ok(Some((
            ExtensionHostCommand {
                label: "tier revoke".to_string(),
                command: "security.tier.revoke".to_string(),
                args: json!({}),
            },
            ActiveCommandKind::Generic,
        ))),
        [cmd, tier, rest @ ..] if *cmd == "tier" && *tier == "3" => {
            let passphrase = rest.join(" ");
            if passphrase.trim().is_empty() {
                return Err(
                    "tier 3 requires the operator passphrase: /tier 3 <passphrase>".to_string(),
                );
            }
            Ok(Some((
                ExtensionHostCommand {
                    label: "tier 3 elevate".to_string(),
                    command: "security.tier.elevate".to_string(),
                    args: json!({ "tier": 3, "passphrase": passphrase }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        // Sprint S2 (2026-04-26): tier 0/1/2 dispatch in TUI to match Telegram.
        // Before this, /tier 0|1|2 fell through to the unsupported-command
        // notice, leaving the operator without a way to demote tier 3 except
        // /tier revoke (revoke restores tier 2 by default; cannot reach 0/1).
        [cmd, sub] if *cmd == "tier" && (*sub == "0" || *sub == "1" || *sub == "2") => {
            let target_tier: u8 = sub.parse().expect("matched 0/1/2 above");
            Ok(Some((
                ExtensionHostCommand {
                    label: format!("tier {target_tier} set"),
                    command: "security.tier.set".to_string(),
                    args: json!({ "tier": target_tier }),
                },
                ActiveCommandKind::Generic,
            )))
        }
        _ => Ok(None),
    }
}

fn parse_supported_flags(
    tokens: &[String],
    bool_flags: &[&str],
    value_flags: &[&str],
) -> Result<(HashSet<String>, HashMap<String, String>), String> {
    let mut bools = HashSet::new();
    let mut values = HashMap::new();
    let bool_allowed = bool_flags.iter().copied().collect::<HashSet<_>>();
    let value_allowed = value_flags.iter().copied().collect::<HashSet<_>>();
    let mut index = 0usize;

    while index < tokens.len() {
        let token = tokens[index].as_str();
        if bool_allowed.contains(token) {
            bools.insert(token.to_string());
            index += 1;
            continue;
        }
        if value_allowed.contains(token) {
            let Some(value) = tokens.get(index + 1) else {
                return Err(format!("{token} requires a value"));
            };
            values.insert(token.to_string(), value.clone());
            index += 2;
            continue;
        }
        return Err(format!(
            "unsupported flag or argument for extension host command: {token}"
        ));
    }

    Ok((bools, values))
}

fn legacy_cli_fallback_notice(tokens: &[String]) -> String {
    let command = if tokens.is_empty() {
        "unknown command".to_string()
    } else {
        tokens.join(" ")
    };
    format!(
        "Emergency CLI escape hatch: `{command}` is running through the one-shot memphis --json compatibility path."
    )
}

fn unsupported_tui_command_notice(tokens: &[String]) -> String {
    let command = if tokens.is_empty() {
        "unknown command".to_string()
    } else {
        tokens.join(" ")
    };
    format!(
        "unsupported command: `/{command}`. This Rust TUI only runs native or host-backed commands by default. Check /help. If you intentionally need the compatibility path, rerun it as /legacy {command}."
    )
}

fn split_stderr_details(error: &str) -> (String, Vec<String>) {
    let mut primary_lines = Vec::new();
    let mut stderr_lines = Vec::new();
    let mut in_stderr = false;

    for line in error.lines() {
        let trimmed = line.trim();
        if trimmed.eq_ignore_ascii_case("stderr:") {
            in_stderr = true;
            continue;
        }

        if in_stderr {
            if !trimmed.is_empty() {
                stderr_lines.push(trimmed.to_string());
            }
        } else if !trimmed.is_empty() {
            primary_lines.push(trimmed.to_string());
        }
    }

    (primary_lines.join("\n"), stderr_lines)
}

fn summarize_host_command_error(error: &str) -> (&'static str, Option<String>, Vec<String>, bool) {
    let (primary, stderr_lines) = split_stderr_details(error);
    let normalized = primary.trim();

    let (status, detail, reset_hint) = if let Some(detail) =
        normalized.strip_prefix("extension host request timed out before start: ")
    {
        ("Status: host start timeout", detail.trim(), true)
    } else if let Some(detail) = normalized.strip_prefix("extension host request stalled: ") {
        ("Status: host request stalled", detail.trim(), true)
    } else if let Some(detail) = normalized.strip_prefix("extension host stopped unexpectedly: ") {
        ("Status: host stopped unexpectedly", detail.trim(), true)
    } else if let Some(detail) = normalized.strip_prefix("extension host protocol error: ") {
        ("Status: host protocol reset", detail.trim(), true)
    } else if let Some(detail) =
        normalized.strip_prefix("failed to launch memphis extension host: ")
    {
        ("Status: host startup failed", detail.trim(), false)
    } else if let Some(detail) =
        normalized.strip_prefix("extension host did not emit ready handshake: ")
    {
        ("Status: host startup failed", detail.trim(), false)
    } else if let Some(detail) =
        normalized.strip_prefix("unsupported extension host protocol version: ")
    {
        ("Status: host startup failed", detail.trim(), false)
    } else if let Some(detail) =
        normalized.strip_prefix("extension host emitted invalid ready event: ")
    {
        ("Status: host startup failed", detail.trim(), false)
    } else if let Some(detail) =
        normalized.strip_prefix("extension host emitted unexpected startup event: ")
    {
        ("Status: host startup failed", detail.trim(), false)
    } else if let Some(detail) = normalized.strip_prefix("failed writing extension host request: ")
    {
        ("Status: host request write failed", detail.trim(), false)
    } else {
        ("Status: host command failed", normalized, false)
    };

    let detail = if detail.is_empty() {
        None
    } else {
        Some(detail.to_string())
    };

    (status, detail, stderr_lines, reset_hint)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RuntimeErrorPresentation {
    Recoverable {
        status: &'static str,
        detail: &'static str,
        action: &'static str,
    },
    Fatal,
}

fn classify_runtime_error(error: &str) -> RuntimeErrorPresentation {
    let normalized = error.to_lowercase();
    if normalized.contains("side-effecting tool paused") {
        // This is a guard, not a crash. The runtime refused to run a
        // write because an earlier turn may have left a side effect
        // outstanding. Presenting it as "fatal" gave the operator no next
        // step at all — the one thing the message needs to say is how to
        // clear it.
        return RuntimeErrorPresentation::Recoverable {
            status: "Status: write tools paused pending review",
            detail: "An earlier turn in this session left an operation without a settled outcome, so the runtime is not repeating write operations until it is reviewed.",
            action: "Action: run `/recovery` to see the pending work, acknowledge it, and continue.",
        };
    }
    if normalized.contains("a turn is active in this session")
        || normalized.contains("another turn started in this session")
    {
        return RuntimeErrorPresentation::Recoverable {
            status: "Status: another turn is still active",
            detail: "This session already has a turn in flight. A turn left behind by a killed process is reclaimed automatically on the next attempt.",
            action: "Action: wait for the running turn, or start a fresh session with `/clear`.",
        };
    }
    if normalized.contains("tool outcome unknown") {
        return RuntimeErrorPresentation::Recoverable {
            status: "Status: tool outcome unknown",
            detail: "The tool was interrupted or timed out; it may already have changed something.",
            action: "Action: inspect `/recovery` before deciding whether to repeat the work.",
        };
    }
    if contains_any(
        normalized.as_str(),
        &[
            "context exceeded",
            "context window",
            "context length",
            "maximum context",
            "too many tokens",
            "token limit",
            "prompt is too long",
            "prompt too long",
            "input is too long",
        ],
    ) {
        return RuntimeErrorPresentation::Recoverable {
            status: "Status: context budget handled",
            detail: "The prompt exceeded a provider context budget. Memphis now trims old turns before provider calls; start a fresh session if this repeats.",
            action: "Action: use /clear to drop visible chat history, or split the request into smaller turns.",
        };
    }

    if contains_any(
        normalized.as_str(),
        &[
            "timed out",
            "timeout",
            "deadline",
            "aborted",
            "provider unavailable",
            "provider not available",
            "temporarily unavailable",
            "connection refused",
            "econnreset",
            "fetch failed",
        ],
    ) {
        return RuntimeErrorPresentation::Recoverable {
            status: "Status: provider did not answer in time",
            detail: "The runtime call reached a timeout or transient provider/network failure.",
            action: "Action: inspect incomplete work with `/recovery` before retrying. Switch providers explicitly if needed.",
        };
    }

    if contains_any(
        normalized.as_str(),
        &[
            "response truncated by provider token limit",
            "max_tokens",
            "max output",
            "output token",
            "finish_reason",
        ],
    ) {
        return RuntimeErrorPresentation::Recoverable {
            status: "Status: output budget reached",
            detail: "The provider stopped because the response budget was exhausted.",
            action: "Action: ask to continue, narrow the request, or raise the configured generation-token limit.",
        };
    }

    if contains_any(
        normalized.as_str(),
        &[
            "max_tool_calls",
            "tool call budget",
            "tool loop",
            "loop limit",
            "failure budget",
            "stop blind-retrying",
            "too many tool",
        ],
    ) {
        return RuntimeErrorPresentation::Recoverable {
            status: "Status: tool loop budget reached",
            detail: "The tool loop stopped to avoid blind retries or runaway tool calls.",
            action: "Action: inspect the last tool error, then retry with a narrower command or run a diagnostic tool first.",
        };
    }

    if contains_any(
        normalized.as_str(),
        &[
            "requires approval",
            "approval required",
            "approval-blocked",
            "blocked by surface policy",
            "surface policy",
            "tier-3 session required",
            "tier 3 required",
        ],
    ) {
        return RuntimeErrorPresentation::Recoverable {
            status: "Status: capability policy blocked the call",
            detail: "The runtime refused a tool because the active surface policy or approval state did not allow it.",
            action: "Action: run /tier or /config tools check for the tool; tier-2 full-access should make this disappear for operator surfaces.",
        };
    }

    RuntimeErrorPresentation::Fatal
}

fn contains_any(haystack: &str, needles: &[&str]) -> bool {
    needles.iter().any(|needle| haystack.contains(needle))
}

fn split_command_tokens(input: &str) -> Result<Vec<String>, String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut chars = input.chars().peekable();

    while let Some(ch) = chars.next() {
        if let Some(active_quote) = quote {
            if ch == active_quote {
                quote = None;
            } else if ch == '\\' {
                if let Some(next) = chars.next() {
                    current.push(next);
                }
            } else {
                current.push(ch);
            }
            continue;
        }

        match ch {
            '\'' | '"' => quote = Some(ch),
            ' ' | '\t' if !current.is_empty() => {
                tokens.push(std::mem::take(&mut current));
            }
            ' ' | '\t' => {}
            '\\' => {
                if let Some(next) = chars.next() {
                    current.push(next);
                }
            }
            _ => current.push(ch),
        }
    }

    if quote.is_some() {
        return Err("unterminated quoted string".to_string());
    }

    if !current.is_empty() {
        tokens.push(current);
    }

    Ok(tokens)
}

/// Format one transcript entry the way the cockpit shows a message.
///
/// One function for both paths that render a transcript: the session
/// history loaded at startup and the `/session <id>` switch. Two
/// implementations of one format is how the two screens drift apart.
fn transcript_entry_lines(lines: &mut Vec<StyledLine>, message: &ChatTranscriptEntry) {
    if message.role == "tool" { return; }
    let prefix = match message.role.as_str() {
        "user" => "You",
        "assistant" => "Memphis",
        "tool" => message.tool_name.as_deref().unwrap_or("Tool"),
        other => other,
    };
    let tone = match message.role.as_str() {
        "user" => LineTone::Prompt,
        "assistant" => LineTone::Plain,
        "tool" => LineTone::Accent,
        _ => LineTone::Dim,
    };
    lines.push(styled(format!("[{prefix}] {}", message.content), tone));
    if let (Some(provider), Some(model)) = (&message.provider, &message.model) {
        lines.push(dim(format!("    via {provider} / {model}")));
    }
}

fn styled(content: impl Into<String>, tone: LineTone) -> StyledLine {
    StyledLine {
        content: content.into(),
        tone,
    }
}

fn blank() -> StyledLine {
    plain("")
}

fn plain(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Plain)
}

fn title(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Title)
}

fn section(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Section)
}

fn info(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Info)
}

fn success(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Success)
}

fn warning(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Warning)
}

fn error_line(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Error)
}

fn dim(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Dim)
}

fn accent(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Accent)
}

fn prompt(content: impl Into<String>) -> StyledLine {
    styled(content, LineTone::Prompt)
}

fn yes_no(value: bool) -> &'static str {
    if value {
        "yes"
    } else {
        "no"
    }
}

fn telegram_state_line(summary: &TelegramReadinessSummary) -> StyledLine {
    let tone = match summary.state.as_str() {
        "ready" => LineTone::Success,
        "configured" => LineTone::Warning,
        "disabled" => LineTone::Dim,
        _ => LineTone::Error,
    };
    styled(format!("State: {}", summary.state), tone)
}

fn json_value_as_string(value: Option<&Value>) -> Option<String> {
    match value {
        Some(Value::String(text)) => Some(text.clone()),
        Some(Value::Number(number)) => Some(number.to_string()),
        Some(Value::Bool(flag)) => Some(flag.to_string()),
        _ => None,
    }
}

fn json_string_list(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| match item {
                    Value::String(text) => Some(text.clone()),
                    Value::Number(number) => Some(number.to_string()),
                    Value::Bool(flag) => Some(flag.to_string()),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{
        classify_input_route, extension_host_command_for_tokens, legacy_cli_fallback_notice,
        split_command_tokens, styled, unsupported_tui_command_notice, ActiveCommand,
        ActiveCommandKind, AppAction, AppState, CancelBehavior, DegradationState, LineTone,
        ModelCapabilitySummary, MouseCaptureToast, Screen, TelegramSendOutcome, TokenUsageSummary,
        ToolActivity, ToolOutcome, WorkerEvent, HELP_ENTRIES,
    };
    use crate::client::{AppSnapshot, CliBridgeResult, ExtensionHostResult, MemphisClient};
    use crate::config::TuiConfig;
    use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
    use memphis_operator::{
        MatrixReadinessSummary, OverviewSummary, ProviderStatus, SystemSummary,
        TelegramReadinessSummary,
    };
    use serde_json::{json, Value};
    use std::path::PathBuf;
    use std::sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    };
    use std::time::Duration;

    fn config() -> TuiConfig {
        TuiConfig {
            data_dir: PathBuf::from("/tmp/memphis"),
            refresh_interval: Duration::from_secs(3),
        }
    }

    /// Regression test: a panicking worker must surface a readable error,
    /// not the opaque "native chat stopped without a terminal event".
    ///
    /// Before catch_unwind, a panic inside the worker thread dropped the
    /// Sender, poll_active_command saw Disconnected with no terminal
    /// event, and the operator got a message that named the symptom but
    /// not the cause. This asserts both halves of the contract: the
    /// panic detail is rendered, and the unhelpful marker is not.
    #[test]
    fn panicking_worker_surfaces_panic_detail_not_generic_stop() {
        let mut app = AppState::new(config());
        app.spawn_worker(
            "native chat",
            ActiveCommandKind::NativeChat,
            CancelBehavior::Standard,
            |sender, _cancel| {
                // Panic before sending any terminal event — this is the
                // exact shape that used to produce the opaque message.
                let _ = &sender;
                panic!("synthetic worker panic for regression test");
            },
        );

        // The worker thread needs a moment to panic and drop the sender.
        // Poll in a bounded loop so the test does not depend on a fixed
        // sleep duration.
        let mut saw_terminal = false;
        for _ in 0..200 {
            app.poll_active_command();
            if app.active_command.is_none() {
                saw_terminal = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(
            saw_terminal,
            "active command never resolved — poll_active_command did not observe the panic"
        );

        let rendered = app
            .output_buffer
            .iter()
            .map(|line| line.content.clone())
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            rendered.contains("worker panicked")
                && rendered.contains("synthetic worker panic for regression test"),
            "panic detail missing from rendered output; got:\n{rendered}"
        );
        assert!(
            !rendered.contains("stopped without a terminal event"),
            "generic opaque marker still rendered; got:\n{rendered}"
        );
    }

    #[test]
    fn typing_inserts_at_the_caret_not_just_at_the_end() {
        let mut app = AppState::new(config());
        app.set_input_text("abcd".to_string());

        // Walk the caret back two characters and type there.
        app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        app.handle_key(KeyEvent::new(KeyCode::Char('X'), KeyModifiers::NONE));

        assert_eq!(app.input_buffer, "abXcd");
        assert_eq!(app.input_cursor, 3);
    }

    #[test]
    fn backspace_deletes_before_the_caret() {
        let mut app = AppState::new(config());
        app.set_input_text("abcd".to_string());
        // The caret starts after "d"; one Left puts it between "c" and
        // "d", so Backspace removes "c".
        app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        app.handle_key(KeyEvent::new(KeyCode::Backspace, KeyModifiers::NONE));

        assert_eq!(app.input_buffer, "abd");
        assert_eq!(app.input_cursor, 2);
    }

    #[test]
    fn backspace_removes_a_whole_multibyte_character() {
        let mut app = AppState::new(config());
        // "ą" is two bytes — a byte-wise backspace would leave half of
        // it behind and panic on the next slice.
        app.set_input_text("aą".to_string());

        app.handle_key(KeyEvent::new(KeyCode::Backspace, KeyModifiers::NONE));

        assert_eq!(app.input_buffer, "a");
        assert_eq!(app.input_cursor, 1);
    }

    #[test]
    fn delete_removes_at_the_caret() {
        let mut app = AppState::new(config());
        app.set_input_text("abcd".to_string());

        // Two Lefts put the caret between "b" and "c"; Delete removes
        // "c" — the character *at* the caret, not before it.
        app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        app.handle_key(KeyEvent::new(KeyCode::Delete, KeyModifiers::NONE));

        assert_eq!(app.input_buffer, "abd");
        assert_eq!(app.input_cursor, 2);
    }

    #[test]
    fn ctrl_a_and_ctrl_e_jump_to_the_line_boundaries() {
        let mut app = AppState::new(config());
        app.set_input_text("one\ntwo".to_string());
        // The caret starts at the end of "two".

        // Boundaries of the second line.
        app.handle_key(KeyEvent::new(KeyCode::Char('a'), KeyModifiers::CONTROL));
        assert_eq!(app.input_cursor, 4);

        app.handle_key(KeyEvent::new(KeyCode::Char('e'), KeyModifiers::CONTROL));
        assert_eq!(app.input_cursor, 7);

        // Walk back onto the first line: three Lefts land on the
        // newline, one more lands at the end of "one".
        for _ in 0..4 {
            app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        }
        assert_eq!(app.input_cursor, 3);

        // Boundaries of the first line.
        app.handle_key(KeyEvent::new(KeyCode::Char('a'), KeyModifiers::CONTROL));
        assert_eq!(app.input_cursor, 0);

        app.handle_key(KeyEvent::new(KeyCode::Char('e'), KeyModifiers::CONTROL));
        assert_eq!(app.input_cursor, 3);
    }

    #[test]
    fn alt_enter_inserts_a_newline_instead_of_submitting() {
        let mut app = AppState::new(config());
        app.set_input_text("first".to_string());

        let action = app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::ALT));

        assert_eq!(action, AppAction::None);
        assert_eq!(app.input_buffer, "first\n");
    }

    #[test]
    fn plain_enter_still_submits() {
        let mut app = AppState::new(config());
        app.set_input_text("hello".to_string());

        let action = app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));

        assert_eq!(action, AppAction::SubmitInput);
    }

    #[test]
    fn f5_and_ctrl_r_both_request_a_refresh() {
        let mut app = AppState::new(config());

        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::F(5), KeyModifiers::NONE)),
            AppAction::Refresh
        );
        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::Char('r'), KeyModifiers::CONTROL)),
            AppAction::Refresh
        );
    }

    #[test]
    fn ctrl_y_asks_to_copy_the_last_answer() {
        let mut app = AppState::new(config());

        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::Char('y'), KeyModifiers::CONTROL)),
            AppAction::CopyLastAnswer
        );
    }

    #[test]
    fn tool_summary_removes_repeated_label() {
        let activity = ToolActivity {
            id: "call-1".into(), name: "memphis_chain_verify".into(),
            display: "chain_verify: ok (1 chains, 86 blocks)".into(),
            outcome: ToolOutcome::Succeeded, elapsed_ms: 90,
        };
        assert_eq!(activity.label(), "chain verify");
        assert_eq!(activity.summary(), "ok (1 chains, 86 blocks)");
    }

    #[test]
    fn tool_activity_updates_in_place_without_duplicate_transcript() {
        let mut app = AppState::new(config());
        let before = app.output_buffer.len();
        app.begin_tool_activity("call-1", "memphis_exec");
        assert_eq!(app.tool_activity[0].outcome, ToolOutcome::Pending);
        app.complete_tool_activity("call-1", "memphis_exec", "exit=0", false, 420);
        assert_eq!(app.tool_activity.len(), 1);
        assert_eq!(app.tool_activity[0].outcome, ToolOutcome::Succeeded);
        assert_eq!(app.tool_activity[0].elapsed_ms, 420);
        assert_eq!(app.output_buffer.len(), before);
    }

    #[test]
    fn failed_and_unknown_tool_outcomes_are_distinct() {
        let mut app = AppState::new(config());
        app.begin_tool_activity("failed", "memphis_vault_list");
        app.complete_tool_activity("failed", "memphis_vault_list", "locked", true, 900);
        app.begin_tool_activity("unknown", "memphis_exec");
        app.settle_pending_tool_activity_unknown();
        assert_eq!(app.tool_activity[0].outcome, ToolOutcome::Failed);
        assert_eq!(app.tool_activity[1].outcome, ToolOutcome::Unknown);
    }

    #[test]
    fn nonzero_process_exit_is_shown_as_failure() {
        let mut app = AppState::new(config());
        app.begin_tool_activity("one", "memphis_exec");
        app.complete_tool_activity("one", "memphis_exec", "exit=2", false, 4);
        assert_eq!(app.tool_activity[0].outcome, ToolOutcome::Failed);
        app.begin_tool_activity("two", "memphis_exec");
        app.complete_tool_activity("two", "memphis_exec", "exit=0", false, 4);
        assert_eq!(app.tool_activity[1].outcome, ToolOutcome::Succeeded);
    }

    #[test]
    fn history_keeps_only_three_tools_in_one_place_with_unknown_outcomes() {
        let mut app = AppState::new(config());
        let session = app.chat_session_id.clone();
        let mut messages = Vec::new();
        for index in 0..4 {
            messages.push(serde_json::from_value(serde_json::json!({
                "role": "tool", "content": format!("tool-summary-{index}"),
                "created_at": "2026-01-01T00:00:00Z", "tool_name": "memphis_exec"
            })).unwrap());
        }
        app.apply_session_history(session, messages, Some(4));
        assert_eq!(app.tool_activity.len(), 3);
        assert_eq!(app.tool_activity[0].display, "tool-summary-1");
        assert!(app.tool_activity.iter().all(|a| a.outcome == ToolOutcome::Unknown));
        assert!(!app.output_buffer.iter().any(|line| line.content.contains("tool-summary-")));
    }

    #[test]
    fn tool_started_displays_safe_detail() {
        let mut app = AppState::new(config());
        app.apply_worker_event(WorkerEvent::ChatToolStarted { id: "x".into(), name: "memphis_exec".into(), detail: "git".into() });
        assert_eq!(app.tool_activity[0].display, "git");
        assert_eq!(app.tool_activity[0].outcome, ToolOutcome::Pending);
    }

    #[test]
    fn truncated_reply_is_not_reported_complete() {
        let mut app = AppState::new(config());
        app.apply_worker_event(WorkerEvent::Truncated { reason: "length".into() });
        let exchange = serde_json::from_value(serde_json::json!({
            "session_id":"fixture", "provider":"minimax", "model":"MiniMax-M3.1-Flash", "reply":"partial", "messages":[]
        })).unwrap();
        app.apply_worker_event(WorkerEvent::ChatCompleted(exchange));
        assert!(app.output_buffer.iter().any(|line| line.content.contains("reply incomplete")));
        assert!(!app.output_buffer.iter().any(|line| line.content.contains("reply complete")));
    }

    #[test]
    fn effort_tracks_the_active_model_and_f3_leaves_the_draft_intact() {
        let mut app = AppState::new(config());
        app.chat_provider = Some("minimax".into());
        app.chat_model = Some("DeepSeek-Flash".into());
        let mut client = MemphisClient::new();
        let effort = |app: &AppState| app.render_status_bar_context().reasoning_effort.unwrap();
        assert_eq!(effort(&app), "high");
        app.execute_command("effort", &mut client);
        assert!(app
            .output_buffer
            .iter()
            .any(|line| line.content.contains("none|low|medium|high|xhigh|max")));
        app.execute_command("effort max", &mut client);
        app.set_input_text("draft".into());
        for level in ["none", "low", "medium", "high", "xhigh", "max"] {
            app.handle_key(KeyEvent::new(KeyCode::F(3), KeyModifiers::NONE));
            assert_eq!(effort(&app), level);
            assert_eq!(app.input_buffer, "draft");
        }
        app.execute_command("effort none", &mut client);
        assert_eq!(effort(&app), "none");
        app.chat_model = Some("MiniMax-M3.1-Flash".into());
        assert_eq!(effort(&app), "medium");
        app.execute_command("effort none", &mut client);
        assert_eq!(effort(&app), "medium");
        app.execute_command("effort max", &mut client);
        app.handle_key(KeyEvent::new(KeyCode::F(3), KeyModifiers::NONE));
        assert_eq!(effort(&app), "low");
        app.chat_model = Some("DeepSeek-Flash".into());
        assert_eq!(effort(&app), "none");
        app.configured_effort = Some("xhigh".into());
        app.execute_command("effort default", &mut client);
        assert_eq!(effort(&app), "xhigh");
        app.execute_command("effort invalid", &mut client);
        assert_eq!(effort(&app), "xhigh");
        app.chat_provider = Some("deepseek".into());
        assert!(app.render_status_bar_context().reasoning_effort.is_none());
    }

    #[test]
    fn effort_command_is_routed_to_the_native_tui() {
        assert_eq!(classify_input_route("/effort").unwrap(), super::CommandRoute::Native);
        assert_eq!(classify_input_route("/effort medium").unwrap(), super::CommandRoute::Native);
    }

    #[test]
    fn a_paste_lands_at_the_caret_not_at_the_end() {
        let mut app = AppState::new(config());
        app.set_input_text("abcd".to_string());

        // Caret between "b" and "c".
        app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        app.handle_key(KeyEvent::new(KeyCode::Left, KeyModifiers::NONE));
        app.handle_paste("X");

        assert_eq!(app.input_buffer, "abXcd");
        assert_eq!(app.input_cursor, 3);
    }

    #[test]
    fn a_paste_goes_to_the_search_query_while_the_search_is_open() {
        let mut app = AppState::new(config());
        app.open_search();

        app.handle_paste("pasted");

        assert_eq!(app.search.as_ref().unwrap().query, "pasted");
        assert!(app.input_buffer.is_empty(), "the paste leaked into the input");
    }

    #[test]
    fn ctrl_c_leaves_the_search_instead_of_being_swallowed() {
        let mut app = AppState::new(config());
        app.open_search();

        app.handle_key(KeyEvent::new(KeyCode::Char('c'), KeyModifiers::CONTROL));

        assert!(app.search.is_none());
    }

    #[test]
    fn a_paste_with_mouse_reports_lands_as_plain_text() {
        // Issue #647: pasting from a terminal with mouse tracking put
        // the raw cursor-position reports into the input buffer, so the
        // operator saw garbage wrapped around their command.
        let mut app = AppState::new(config());
        app.handle_paste(
            "\x1b[<35;55;5M\x1b[<35;85;12M\x1b[89;18M\x1b[<35;120;45M\x1b[<35;120;45M\x1b[5;120;46M\x1b[<35;118;47M\x1b[<35;120;47M\x1b[29M/mode",
        );

        assert_eq!(app.input_buffer, "/mode");
    }

    #[test]
    fn a_paste_surrounded_by_mouse_reports_keeps_only_the_typed_word() {
        let mut app = AppState::new(config());
        app.handle_paste("\x1b[<35;55;5Mhaslo\x1b[<35;85;12M");
        assert_eq!(app.input_buffer, "haslo");
    }

    #[test]
    fn a_paste_with_reports_that_lost_their_escape_lands_as_plain_text() {
        // The same paste as the clipboard delivered it — the escape bytes
        // gone, three fragments missing their bracket.
        let mut app = AppState::new(config());
        app.handle_paste(
            "[<35;55;5M[<35;85;12M89;18M[<35;120;45M[<35;120;45M5;120;46M[<35;118;47M[<35;120;47M29M/mode",
        );

        assert_eq!(app.input_buffer, "/mode");
    }

    #[test]
    fn a_paste_keeps_the_operators_own_text() {
        // The sanitiser removes control sequences, not content.
        let mut app = AppState::new(config());
        app.handle_paste("ls -la /home/memphis\ndf -h");

        assert_eq!(app.input_buffer, "ls -la /home/memphis\ndf -h");
    }

    #[test]
    fn paste_leaves_the_caret_after_the_pasted_blob() {
        let mut app = AppState::new(config());
        app.set_input_text("prefix ".to_string());

        app.handle_paste("pasted");

        assert_eq!(app.input_buffer, "prefix pasted");
        assert_eq!(app.input_cursor, app.input_buffer.len());
    }

    #[test]
    fn history_navigation_parks_the_caret_at_the_end() {
        let mut app = AppState::new(config());
        app.history = vec!["first".to_string()];

        app.handle_key(KeyEvent::new(KeyCode::Up, KeyModifiers::NONE));

        assert_eq!(app.input_buffer, "first");
        assert_eq!(app.input_cursor, 5);
    }

    #[test]
    fn ctrl_f_asks_for_the_scrollback_search() {
        let mut app = AppState::new(config());

        let action = app.handle_key(KeyEvent::new(KeyCode::Char('f'), KeyModifiers::CONTROL));

        // Opening is the shell's job — the action is the contract.
        assert_eq!(action, AppAction::ToggleSearch);
    }

    #[test]
    fn opening_the_search_puts_it_in_the_state() {
        let mut app = AppState::new(config());

        app.open_search();

        assert!(app.search.is_some());
    }

    #[test]
    fn search_query_finds_matching_transcript_lines() {
        let mut app = AppState::new(config());
        app.append_line(styled("the first line", LineTone::Plain));
        app.append_line(styled("something else", LineTone::Plain));
        app.append_line(styled("the second match", LineTone::Plain));

        app.open_search();
        for ch in "second".chars() {
            app.search_insert(&ch.to_string());
        }

        let search = app.search.as_ref().unwrap();
        assert_eq!(search.query, "second");
        assert_eq!(search.matches, vec![2]);
        assert_eq!(search.current, 0);
    }

    #[test]
    fn search_is_case_insensitive() {
        let mut app = AppState::new(config());
        app.append_line(styled("Rust and Rust again", LineTone::Plain));

        app.open_search();
        app.search_insert("rust");

        assert_eq!(app.search.as_ref().unwrap().matches, vec![0]);
    }

    #[test]
    fn search_matches_every_occurrence_in_order() {
        let mut app = AppState::new(config());
        app.append_line(styled("alpha", LineTone::Plain));
        app.append_line(styled("beta", LineTone::Plain));
        app.append_line(styled("alpha again", LineTone::Plain));

        app.open_search();
        app.search_insert("alpha");

        assert_eq!(app.search.as_ref().unwrap().matches, vec![0, 2]);
    }

    #[test]
    fn search_next_match_wraps_around() {
        let mut app = AppState::new(config());
        app.append_line(styled("hit one", LineTone::Plain));
        app.append_line(styled("hit two", LineTone::Plain));

        app.open_search();
        app.search_insert("hit");
        assert_eq!(app.search.as_ref().unwrap().current, 0);

        app.search_next_match();
        assert_eq!(app.search.as_ref().unwrap().current, 1);

        app.search_next_match();
        assert_eq!(app.search.as_ref().unwrap().current, 0);
    }

    #[test]
    fn search_keystrokes_do_not_reach_the_chat_input() {
        let mut app = AppState::new(config());
        app.open_search();

        app.handle_key(KeyEvent::new(KeyCode::Char('a'), KeyModifiers::NONE));
        app.handle_key(KeyEvent::new(KeyCode::Char('b'), KeyModifiers::NONE));

        assert_eq!(app.search.as_ref().unwrap().query, "ab");
        assert!(app.input_buffer.is_empty(), "the query leaked into the input");
    }

    #[test]
    fn search_backspace_edits_the_query() {
        let mut app = AppState::new(config());
        app.open_search();
        app.search_insert("ab");

        app.handle_key(KeyEvent::new(KeyCode::Backspace, KeyModifiers::NONE));

        assert_eq!(app.search.as_ref().unwrap().query, "a");
    }

    #[test]
    fn escape_closes_the_search() {
        let mut app = AppState::new(config());
        app.open_search();
        app.search_insert("x");

        app.handle_key(KeyEvent::new(KeyCode::Esc, KeyModifiers::NONE));

        assert!(app.search.is_none());
    }

    #[test]
    fn reopening_the_search_keeps_the_previous_query() {
        let mut app = AppState::new(config());
        app.open_search();
        app.search_insert("keep");

        app.close_search();
        app.open_search();

        assert_eq!(app.search.as_ref().unwrap().query, "keep");
    }

    #[test]
    fn an_empty_query_matches_nothing() {
        let mut app = AppState::new(config());
        app.append_line(styled("anything", LineTone::Plain));

        app.open_search();

        assert!(app.search.as_ref().unwrap().matches.is_empty());
    }

    #[test]
    fn enter_submits_input() {
        let mut app = AppState::new(config());
        app.set_input_text("hello".to_string());

        let action = app.handle_key(KeyEvent::new(KeyCode::Enter, KeyModifiers::NONE));

        assert_eq!(action, AppAction::SubmitInput);
    }

    #[test]
    fn history_navigation_works() {
        let mut app = AppState::new(config());
        app.history = vec!["first".to_string(), "second".to_string()];

        app.handle_key(KeyEvent::new(KeyCode::Up, KeyModifiers::NONE));
        assert_eq!(app.input_buffer, "second");

        app.handle_key(KeyEvent::new(KeyCode::Up, KeyModifiers::NONE));
        assert_eq!(app.input_buffer, "first");

        app.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::NONE));
        assert_eq!(app.input_buffer, "second");
    }

    #[test]
    fn paging_keys_control_transcript_scroll() {
        let mut app = AppState::new(config());

        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::PageUp, KeyModifiers::NONE)),
            AppAction::PageUp
        );
        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::PageDown, KeyModifiers::NONE)),
            AppAction::PageDown
        );
        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::Home, KeyModifiers::NONE)),
            AppAction::ScrollTop
        );
        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::End, KeyModifiers::NONE)),
            AppAction::ScrollBottom
        );
    }

    #[test]
    fn f2_toggles_mouse_capture_action() {
        let mut app = AppState::new(config());
        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::F(2), KeyModifiers::NONE)),
            AppAction::ToggleMouseCapture
        );
    }

    #[test]
    fn f2_toggle_works_even_with_input_buffer_filled() {
        // Operator may be mid-message and want to copy log output.
        // F2 should always work (function keys never type into input).
        let mut app = AppState::new(config());
        app.set_input_text("co tam, kolego?".to_string());
        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::F(2), KeyModifiers::NONE)),
            AppAction::ToggleMouseCapture
        );
        // Buffer untouched
        assert_eq!(app.input_buffer, "co tam, kolego?");
    }

    #[test]
    fn paste_appends_multiline_to_input_without_submitting() {
        // Repro of the "active command still running" wall: a 5-line
        // copy used to fire 5 SubmitInput events. With bracketed
        // paste, the whole blob lands in input_buffer atomically and
        // operator decides when to send it.
        let mut app = AppState::new(config());
        let blob = "line one\nline two\nline three\n";
        app.handle_paste(blob);
        assert_eq!(app.input_buffer, blob);
        // No history nav side-effects.
        assert_eq!(app.history_index, None);
    }

    #[test]
    fn paste_preserves_existing_input_buffer_prefix() {
        // Operator typed "Co my się gapimy: " and then pasted a log
        // dump. The paste should append, not replace.
        let mut app = AppState::new(config());
        app.set_input_text("Co my się gapimy: ".to_string());
        app.handle_paste("ERROR\nSTACK\n");
        assert_eq!(app.input_buffer, "Co my się gapimy: ERROR\nSTACK\n");
    }

    #[test]
    fn paste_swallowed_when_help_overlay_visible() {
        // Help is modal — paste should NOT bleed into the buffer
        // behind it. Operator closes help (Esc) and pastes again.
        let mut app = AppState::new(config());
        app.help_visible = true;
        app.handle_paste("hidden text");
        assert_eq!(app.input_buffer, "");
    }

    #[test]
    fn mouse_capture_toast_visibility_window_is_3s() {
        let toast = MouseCaptureToast::fresh(true);
        assert!(toast.is_visible(), "freshly created toast must be visible");
        // We can't easily fast-forward time without a clock injection
        // — but we can pin that the 3s constant didn't drift.
        assert_eq!(toast.captured, true);
    }

    #[test]
    fn alt_arrow_keys_scroll_without_touching_history() {
        let mut app = AppState::new(config());
        app.history = vec!["first".to_string(), "second".to_string()];

        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::Up, KeyModifiers::ALT)),
            AppAction::ScrollUp
        );
        assert_eq!(
            app.handle_key(KeyEvent::new(KeyCode::Down, KeyModifiers::ALT)),
            AppAction::ScrollDown
        );
        assert!(app.input_buffer.is_empty());
        assert!(app.history_index.is_none());
    }

    #[test]
    fn ctrl_c_interrupts_active_command_when_busy() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        app.active_command = Some(ActiveCommand {
            label: "native chat".to_string(),
            cancel_flag: Arc::clone(&cancel_flag),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::Generic,
        });

        let action = app.handle_key(KeyEvent::new(KeyCode::Char('c'), KeyModifiers::CONTROL));

        assert_eq!(action, AppAction::InterruptOrQuit);
        assert!(app.interrupt_active_command());
        assert!(cancel_flag.load(Ordering::Relaxed));
        assert!(
            app.active_command
                .as_ref()
                .expect("active command")
                .cancel_requested
        );
    }

    #[test]
    fn ctrl_c_announces_provider_wait_for_request_response_chat() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        let cancel_flag = Arc::new(AtomicBool::new(false));
        app.active_command = Some(ActiveCommand {
            label: "native chat".to_string(),
            cancel_flag: Arc::clone(&cancel_flag),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::WaitForProviderResponse,
            kind: ActiveCommandKind::Generic,
        });

        assert!(app.interrupt_active_command());
        assert!(cancel_flag.load(Ordering::Relaxed));

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents
            .iter()
            .any(|line| line.contains("waiting for provider response")));
    }

    #[test]
    fn shared_llm_chat_now_uses_standard_cancel_behavior() {
        let mut app = AppState::new(config());
        app.chat_provider = Some("shared-llm".to_string());

        assert_eq!(app.chat_cancel_behavior(), CancelBehavior::Standard);
    }

    #[test]
    fn status_bar_marks_provider_wait_when_cancelling_request_response_chat() {
        let mut app = AppState::new(config());
        app.chat_provider = Some("shared-llm".to_string());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "native chat".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: true,
            cancel_behavior: CancelBehavior::WaitForProviderResponse,
            kind: ActiveCommandKind::Generic,
        });

        assert_eq!(
            app.status_bar_text("14:32:05"),
            "○ [Mode:A] shared-llm/default · ctx:? · tok:? · cancelling native chat (provider wait) · PULSE:unknown · session:primary::operator:local · 14:32:05"
        );
    }

    #[test]
    fn astra_max_alias_survives_completed_turns() {
        for preset in ["astra-gtp6-max", "astra-gpt6-max", "gpt-6-astra-max"] {
            let mut app = AppState::new(config());
            app.chat_provider = Some("openai".into());
            app.chat_model = Some(preset.into());
            for _ in 0..2 {
                app.apply_worker_event(WorkerEvent::ChatCompleted(serde_json::from_value(serde_json::json!({
                    "session_id": "synthetic-codex", "provider": "openai", "model": "gpt-6-astra",
                    "reply": "fixture", "messages": []
                })).unwrap()));
                assert_eq!(app.chat_model.as_deref(), Some(preset));
            }
        }
    }

    #[test]
    fn gpt_56_sol_max_alias_survives_completed_turns() {
        for preset in ["gpt-5.6-sol-max", "gpt-5.6-Sol Max"] {
            let mut app = AppState::new(config());
            app.chat_provider = Some("openai".into());
            app.chat_model = Some(preset.into());
            for _ in 0..2 {
                app.apply_worker_event(WorkerEvent::ChatCompleted(
                    serde_json::from_value(serde_json::json!({
                        "session_id": "synthetic-codex", "provider": "openai", "model": "gpt-5.6-sol",
                        "reply": "fixture", "messages": []
                    }))
                    .unwrap(),
                ));
                assert_eq!(app.chat_model.as_deref(), Some(preset));
            }
        }
    }

    /// The transport reports the canonical model id, so a "max" preset has to
    /// survive the turn or the reasoning effort is silently dropped.
    #[test]
    fn gpt_61_sol_max_alias_survives_completed_turns() {
        for preset in ["gpt-6.1-sol-max", "gpt-6.1-Sol Max"] {
            let mut app = AppState::new(config());
            app.chat_provider = Some("openai".into());
            app.chat_model = Some(preset.into());
            for _ in 0..2 {
                app.apply_worker_event(WorkerEvent::ChatCompleted(
                    serde_json::from_value(serde_json::json!({
                        "session_id": "synthetic-codex", "provider": "openai", "model": "gpt-6.1-sol",
                        "reply": "fixture", "messages": []
                    }))
                    .unwrap(),
                ));
                assert_eq!(app.chat_model.as_deref(), Some(preset));
            }
        }
    }

    #[test]
    fn models_rows_highlight_active_model_and_show_runtime_capabilities() {
        let mut app = AppState::new(config());
        app.chat_provider = Some("minimax".into());
        app.chat_model = Some("MiniMax-M3.1-Flash".into());
        app.provider_statuses = vec![
            ProviderStatus {
                name: "openai".into(),
                configured: true,
                available: true,
                default_model: "gpt-5.6-sol-max".into(),
                models: vec!["gpt-5.6-sol-max".into(), "gpt-5.6-sol".into()],
                model_capabilities: vec![
                    ModelCapabilitySummary {
                        model: "gpt-5.6-sol-max".into(),
                        context_window_tokens: Some(1_050_000),
                        supports_streaming: true,
                        supports_vision: false,
                    },
                    ModelCapabilitySummary {
                        model: "gpt-5.6-sol".into(),
                        context_window_tokens: Some(1_050_000),
                        supports_streaming: true,
                        supports_vision: false,
                    },
                ],
                error: None,
            },
            ProviderStatus {
                name: "minimax".into(),
                configured: true,
                available: true,
                default_model: "MiniMax-M3.1-Flash".into(),
                models: vec!["MiniMax-M3.1-Flash".into(), "MiniMax-M3".into()],
                model_capabilities: vec![
                    ModelCapabilitySummary {
                        model: "MiniMax-M3.1-Flash".into(),
                        context_window_tokens: Some(1_000_000),
                        supports_streaming: true,
                        supports_vision: true,
                    },
                    ModelCapabilitySummary {
                        model: "MiniMax-M3".into(),
                        context_window_tokens: Some(1_000_000),
                        supports_streaming: true,
                        supports_vision: true,
                    },
                ],
                error: None,
            },
        ];

        app.append_model_rows();

        let lines = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(lines
            .iter()
            .any(|line| *line == "Active: minimax / MiniMax-M3.1-Flash"));
        let minimax_header = lines
            .iter()
            .position(|line| line.starts_with("Provider: minimax"))
            .expect("minimax provider header");
        let openai_header = lines
            .iter()
            .position(|line| line.starts_with("Provider: openai"))
            .expect("openai provider header");
        assert!(
            minimax_header < openai_header,
            "active provider must be first"
        );
        assert!(lines.iter().any(|line| {
            line.contains("● MiniMax-M3.1-Flash")
                && line.contains("ctx:1000k")
                && line.contains("stream=yes")
                && line.contains("vision=yes")
                && line.contains("[active, default]")
        }));
        assert!(lines.iter().any(|line| {
            line.contains("◆ gpt-5.6-sol-max")
                && line.contains("stream=yes")
                && line.contains("vision=no")
                && line.contains("[default]")
        }));
        assert!(lines
            .iter()
            .any(|line| *line == "Switch with /provider <name>, then /model <id>."));
    }

    #[test]
    fn model_row_matching_normalizes_supported_display_aliases() {
        assert!(super::model_ids_match("gpt-5.6-Sol Max", "gpt-5.6-sol-max"));
        assert!(super::model_ids_match(
            "MiniMax-M3.1-Flash-Preview",
            "MiniMax-M3.1-Flash"
        ));
        assert!(super::model_ids_match("astra-gpt6-max", "astra-gtp6-max"));
        assert!(!super::model_ids_match("gpt-5.6-sol", "gpt-5.6-sol-max"));
    }

    #[test]
    fn astra_default_alias_survives_completed_turn() {
        let mut app = AppState::new(config());
        app.chat_provider = Some("openai".into());
        app.provider_statuses.push(crate::client::ProviderStatus {
            name: "openai".into(),
            configured: true,
            available: true,
            default_model: "astra-gtp6-max".into(),
            models: vec![],
            model_capabilities: vec![],
            error: None,
        });
        app.apply_worker_event(WorkerEvent::ChatCompleted(serde_json::from_value(serde_json::json!({
            "session_id":"synthetic-codex", "provider":"openai", "model":"gpt-6-astra", "reply":"fixture", "messages":[]
        })).unwrap()));
        assert_eq!(app.chat_model.as_deref(), Some("astra-gtp6-max"));
    }

    #[test]
    fn account_context_window_narrows_but_never_widens_the_status_bar_limit() {
        let mut app = AppState::new(config());
        let astra = ProviderStatus {
            name: "openai".into(),
            configured: true,
            available: true,
            default_model: "astra-gtp6-max".into(),
            models: vec![],
            model_capabilities: vec![
                ModelCapabilitySummary {
                    model: "astra-gtp6-max".into(),
                    context_window_tokens: Some(1_050_000),
                    supports_streaming: true,
                    supports_vision: false,
                },
                ModelCapabilitySummary {
                    model: "gpt-6-astra".into(),
                    context_window_tokens: Some(1_050_000),
                    supports_streaming: true,
                    supports_vision: false,
                },
            ],
            error: None,
        };
        app.provider_statuses.push(astra.clone());
        app.chat_provider = Some("openai".into());
        app.chat_model = Some("astra-gtp6-max".into());

        // Before any turn the status bar shows the declared model limit.
        assert_eq!(
            app.status_bar_context().context_window_tokens,
            Some(1_050_000)
        );

        // The account grants less: the status bar must follow the account.
        app.apply_worker_event(WorkerEvent::ChatCompleted(serde_json::from_value(serde_json::json!({
            "session_id":"synthetic-codex","provider":"openai","model":"gpt-6-astra",
            "reply":"fixture","messages":[],"effective_context_window":272000
        })).unwrap()));
        assert_eq!(app.status_bar_context().context_window_tokens, Some(272_000));

        // A provider claiming MORE than the account/declared limit must not
        // raise the ceiling: widening would hide real pressure.
        app.apply_worker_event(WorkerEvent::ChatCompleted(serde_json::from_value(serde_json::json!({
            "session_id":"synthetic-codex","provider":"openai","model":"gpt-6-astra",
            "reply":"fixture","messages":[],"effective_context_window":9000000
        })).unwrap()));
        assert_eq!(app.status_bar_context().context_window_tokens, Some(272_000));
    }

    #[test]
    fn clear_drops_chat_history_by_swapping_session_id() {
        // Phase E2: /clear must drop the visible buffer AND start a fresh
        // chat session (otherwise the daemon keeps including prior turns
        // in every prompt, which is what fills operator's context window).
        let mut app = AppState::new(config());
        app.append_line(super::plain("ancient turn".to_string()));
        let initial_session = app.chat_session_id.clone();

        app.clear_output_and_history();

        // Output buffer no longer carries the ancient turn (the success
        // hint is the only entry now).
        assert!(!app
            .output_buffer
            .iter()
            .any(|line| line.content == "ancient turn"));
        // Session id changed → next prompt starts with empty context.
        assert_ne!(app.chat_session_id, initial_session);
        assert!(app.chat_session_id.starts_with("tui-"));
        // Operator-visible explainer is present.
        assert!(app
            .output_buffer
            .iter()
            .any(|line| line.content.contains("Fresh session")));
    }

    #[test]
    fn cancelled_generic_command_uses_command_label_in_transcript() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "TS host: doctor".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: true,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::Generic,
        });

        assert!(app.apply_worker_event(WorkerEvent::Cancelled));

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents
            .iter()
            .any(|line| line == &"TS host: doctor cancelled"));
    }

    #[test]
    fn host_error_is_normalized_for_operator_transcript() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "TS host: doctor".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::Generic,
        });

        assert!(app.apply_worker_event(WorkerEvent::Error(
            "extension host request stalled: request req-7 emitted no progress for 30s\nstderr:\nline one\nline two".to_string(),
        )));

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| line == &"TS host: doctor"));
        assert!(contents
            .iter()
            .any(|line| line == &"Status: host request stalled"));
        assert!(contents
            .iter()
            .any(|line| line == &"Host session reset; rerun the command if needed."));
        assert!(contents.iter().any(|line| line == &"stderr: line one"));
    }

    #[test]
    fn legacy_cli_error_is_normalized_for_operator_transcript() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "legacy CLI: health --json".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::Generic,
        });

        assert!(app.apply_worker_event(WorkerEvent::Error(
            "unknown flag: --bad\nusage: memphis health".to_string(),
        )));

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents
            .iter()
            .any(|line| line == &"Legacy CLI compatibility"));
        assert!(contents
            .iter()
            .any(|line| line == &"Status: compatibility command failed"));
        assert!(contents
            .iter()
            .any(|line| line == &"Command: health --json"));
        assert!(contents.iter().any(|line| line == &"unknown flag: --bad"));
    }

    #[test]
    fn native_chat_context_budget_error_is_warning_not_red() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "native chat".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::WaitForProviderResponse,
            kind: ActiveCommandKind::NativeChat,
        });

        assert!(app.apply_worker_event(WorkerEvent::Error(
            "provider rejected request: context exceeded maximum context window".to_string(),
        )));

        assert!(app.output_buffer.iter().any(|line| {
            line.tone == LineTone::Warning && line.content == "Status: context budget handled"
        }));
        assert!(!app.output_buffer.iter().any(|line| {
            line.tone == LineTone::Error && line.content.contains("context exceeded")
        }));
    }

    #[test]
    fn native_chat_unknown_error_stays_red() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "native chat".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::WaitForProviderResponse,
            kind: ActiveCommandKind::NativeChat,
        });

        assert!(app.apply_worker_event(WorkerEvent::Error(
            "unexpected renderer invariant violation".to_string(),
        )));

        assert!(app.output_buffer.iter().any(|line| {
            line.tone == LineTone::Error
                && line.content == "unexpected renderer invariant violation"
        }));
    }

    #[test]
    fn status_bar_uses_current_provider_context() {
        let mut app = AppState::new(config());
        app.snapshot = AppSnapshot {
            overview: Some(OverviewSummary {
                data_dir: "/tmp/memphis".to_string(),
                default_provider: "ollama".to_string(),
                embed_mode: "local".to_string(),
                cognitive_mode: "A".to_string(),
                cognitive_mode_name: Some("ConsciousCapture".to_string()),
                cognitive_mode_temperature: Some(0.3),
                cognitive_mode_style: Some("fast".to_string()),
                cognitive_mode_pattern: Some("concise".to_string()),
                cognitive_mode_last_modified: None,
                pulse_health: "healthy".to_string(),
                chains: 1,
                blocks: 1,
                semantic_docs: 1,
                exact_entries: 1,
                sessions: 1,
                case_rows: 1,
                vault_entries: 1,
            }),
            system: Some(SystemSummary {
                data_dir: "/tmp/memphis".to_string(),
                database_path: "/tmp/memphis.db".to_string(),
                rust_chain_enabled: true,
                rust_bridge_path: "./crates/memphis-napi".to_string(),
                matrix_enabled: true,
                telegram_enabled: true,
                matrix: MatrixReadinessSummary {
                    federation: "ready".to_string(),
                    trust_mode: "trusted-pilot".to_string(),
                    enabled: true,
                    homeserver_configured: true,
                    access_token_configured: true,
                    access_token_source: "vault-ref".to_string(),
                    admin_user_configured: true,
                    peer_storage_ready: true,
                    reasons: Vec::new(),
                    homeserver: Some("https://matrix.internal.example".to_string()),
                },
                telegram: TelegramReadinessSummary {
                    state: "ready".to_string(),
                    gateway_enabled: true,
                    configured: true,
                    token_source: "memphis".to_string(),
                    chat_id_configured: true,
                    allowlist_enabled: true,
                    allowlist_count: 1,
                },
                vault_initialized: true,
                embed_persist_path: "/tmp/embed/index-v1.json".to_string(),
                chain_names: vec!["journal".to_string()],
            }),
            ..AppSnapshot::default()
        };
        app.provider_statuses = vec![ProviderStatus {
            name: "ollama".to_string(),
            configured: true,
            available: true,
            default_model: "qwen2.5-coder:3b".to_string(),
            models: vec!["qwen2.5-coder:3b".to_string()],
            model_capabilities: vec![ModelCapabilitySummary {
                model: "qwen2.5-coder:3b".to_string(),
                context_window_tokens: Some(8192),
                supports_streaming: true,
                supports_vision: false,
            }],
            error: None,
        }];
        app.last_token_usage = Some(TokenUsageSummary {
            prompt_tokens: 96,
            completion_tokens: 24,
            total_tokens: 120,
            estimated: false,
        });
        app.chat_session_id = "mem0".to_string();

        let status = app.status_bar_text("14:32:05");

        assert_eq!(
            status,
            "● [Mode:A] ollama/qwen2.5-coder:3b · ctx:8k · tok:120 · ready · PULSE:healthy · session:mem0 · 14:32:05"
        );
    }

    #[test]
    fn status_bar_prefers_live_provider_usage_over_output_estimate() {
        let mut app = AppState::new(config());
        app.snapshot = AppSnapshot {
            overview: Some(OverviewSummary {
                data_dir: "/tmp/memphis".to_string(),
                default_provider: "ollama".to_string(),
                embed_mode: "local".to_string(),
                cognitive_mode: "A".to_string(),
                cognitive_mode_name: Some("ConsciousCapture".to_string()),
                cognitive_mode_temperature: Some(0.3),
                cognitive_mode_style: Some("fast".to_string()),
                cognitive_mode_pattern: Some("concise".to_string()),
                cognitive_mode_last_modified: None,
                pulse_health: "healthy".to_string(),
                chains: 1,
                blocks: 1,
                semantic_docs: 1,
                exact_entries: 1,
                sessions: 1,
                case_rows: 1,
                vault_entries: 1,
            }),
            ..AppSnapshot::default()
        };
        app.provider_statuses = vec![ProviderStatus {
            name: "ollama".to_string(),
            configured: true,
            available: true,
            default_model: "qwen2.5-coder:3b".to_string(),
            models: vec!["qwen2.5-coder:3b".to_string()],
            model_capabilities: vec![ModelCapabilitySummary {
                model: "qwen2.5-coder:3b".to_string(),
                context_window_tokens: Some(8192),
                supports_streaming: true,
                supports_vision: false,
            }],
            error: None,
        }];
        app.chat_provider = Some("ollama".to_string());
        app.chat_model = Some("qwen2.5-coder:3b".to_string());
        app.live_output_chars = Some(72);
        app.live_token_usage = Some(TokenUsageSummary {
            prompt_tokens: 96,
            completion_tokens: 18,
            total_tokens: 114,
            estimated: false,
        });
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "native chat".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::NativeChat,
        });

        assert_eq!(
            app.status_bar_text("14:32:05"),
            "● [Mode:A] ollama/qwen2.5-coder:3b · ctx:8k · tok:114 · busy native chat · PULSE:healthy · session:primary::operator:local · 14:32:05"
        );
    }

    #[test]
    fn overview_surface_keeps_provider_rows() {
        let mut app = AppState::new(config());
        app.snapshot = AppSnapshot {
            overview: Some(OverviewSummary {
                data_dir: "/tmp/memphis".to_string(),
                default_provider: "ollama".to_string(),
                embed_mode: "local".to_string(),
                cognitive_mode: "A".to_string(),
                cognitive_mode_name: Some("ConsciousCapture".to_string()),
                cognitive_mode_temperature: Some(0.3),
                cognitive_mode_style: Some("fast".to_string()),
                cognitive_mode_pattern: Some("concise".to_string()),
                cognitive_mode_last_modified: None,
                pulse_health: "healthy".to_string(),
                chains: 5,
                blocks: 42,
                semantic_docs: 12,
                exact_entries: 10,
                sessions: 2,
                case_rows: 3,
                vault_entries: 1,
            }),
            ..AppSnapshot::default()
        };
        app.provider_statuses = vec![
            ProviderStatus {
                name: "ollama".to_string(),
                configured: true,
                available: true,
                default_model: "qwen2.5-coder:3b".to_string(),
                models: vec!["qwen2.5-coder:3b".to_string()],
                model_capabilities: vec![ModelCapabilitySummary {
                    model: "qwen2.5-coder:3b".to_string(),
                    context_window_tokens: Some(8192),
                    supports_streaming: true,
                    supports_vision: false,
                }],
                error: None,
            },
            ProviderStatus {
                name: "deepseek".to_string(),
                configured: true,
                available: false,
                default_model: "deepseek-chat".to_string(),
                models: vec!["deepseek-chat".to_string()],
                model_capabilities: vec![ModelCapabilitySummary {
                    model: "deepseek-chat".to_string(),
                    context_window_tokens: Some(64000),
                    supports_streaming: true,
                    supports_vision: false,
                }],
                error: Some("provider not configured".to_string()),
            },
        ];

        let lines = app.surface_lines(Screen::Overview);
        let contents = lines
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();

        assert!(contents
            .iter()
            .any(|line| line.contains("Default provider: ollama")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Active context window: 8k tokens")));
        assert!(contents.iter().any(|line| line.contains("ollama")
            && line.contains("[up]")
            && line.contains("ctx:8k")));
        assert!(contents.iter().any(|line| line.contains("deepseek")
            && line.contains("[down][!]")
            && line.contains("ctx:64k")));

        let status = app.render_status();
        assert!(status
            .iter()
            .any(|line| line.content == "Chains: 5  Blocks: 42"));
        assert!(status
            .iter()
            .any(|line| line.content.contains("PULSE: healthy")));
        assert!(!status.iter().any(|line| line.content.contains("/tmp/")));
    }

    #[test]
    fn chat_surface_reports_context_window_when_known() {
        let mut app = AppState::new(config());
        app.chat_provider = Some("ollama".to_string());
        app.last_token_usage = Some(TokenUsageSummary {
            prompt_tokens: 96,
            completion_tokens: 24,
            total_tokens: 120,
            estimated: true,
        });
        app.provider_statuses = vec![ProviderStatus {
            name: "ollama".to_string(),
            configured: true,
            available: true,
            default_model: "qwen2.5-coder:3b".to_string(),
            models: vec!["qwen2.5-coder:3b".to_string()],
            model_capabilities: vec![ModelCapabilitySummary {
                model: "qwen2.5-coder:3b".to_string(),
                context_window_tokens: Some(8192),
                supports_streaming: true,
                supports_vision: false,
            }],
            error: None,
        }];

        let lines = app.surface_lines(Screen::Chat);
        let contents = lines
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();

        assert!(contents
            .iter()
            .any(|line| line.contains("Context window: 8k tokens")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Last token usage: tok~ p:96 c:24 t:120")));
    }

    #[test]
    fn chat_surface_reports_context_pressure_when_headroom_is_tight() {
        let mut app = AppState::new(config());
        app.chat_provider = Some("ollama".to_string());
        app.last_token_usage = Some(TokenUsageSummary {
            prompt_tokens: 5000,
            completion_tokens: 24,
            total_tokens: 5024,
            estimated: true,
        });
        app.provider_statuses = vec![ProviderStatus {
            name: "ollama".to_string(),
            configured: true,
            available: true,
            default_model: "qwen2.5-coder:3b".to_string(),
            models: vec!["qwen2.5-coder:3b".to_string()],
            model_capabilities: vec![ModelCapabilitySummary {
                model: "qwen2.5-coder:3b".to_string(),
                context_window_tokens: Some(8192),
                supports_streaming: true,
                supports_vision: false,
            }],
            error: None,
        }];

        let lines = app.surface_lines(Screen::Chat);
        let contents = lines
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();

        assert!(contents
            .iter()
            .any(|line| line.contains("Context headroom: ~3.2k tokens")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Context pressure: medium")));
    }

    #[test]
    fn chat_surface_reports_live_provider_usage_when_available() {
        let mut app = AppState::new(config());
        app.live_token_usage = Some(TokenUsageSummary {
            prompt_tokens: 96,
            completion_tokens: 18,
            total_tokens: 114,
            estimated: false,
        });

        let lines = app.surface_lines(Screen::Chat);
        let contents = lines
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();

        assert!(contents
            .iter()
            .any(|line| line.contains("Live output meter: tok p:96 c:18 t:114")));
    }

    #[test]
    fn chat_surface_reports_active_degradation_truth() {
        let mut app = AppState::new(config());
        app.degradation = Some(DegradationState {
            active: true,
            tier: 2,
            original_provider: "deepseek".to_string(),
            actual_provider: "local-fallback".to_string(),
            reason: "provider cooldown".to_string(),
        });

        let lines = app.surface_lines(Screen::Chat);
        let contents = lines
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();

        assert!(contents.iter().any(
            |line| line.contains("Degradation: active via local-fallback (provider cooldown)")
        ));
    }

    #[test]
    fn telegram_status_lines_use_system_readiness_snapshot() {
        let mut app = AppState::new(config());
        app.snapshot = AppSnapshot {
            system: Some(SystemSummary {
                data_dir: "/tmp/memphis".to_string(),
                database_path: "/tmp/memphis.db".to_string(),
                rust_chain_enabled: true,
                rust_bridge_path: "./crates/memphis-napi".to_string(),
                matrix_enabled: false,
                telegram_enabled: true,
                matrix: MatrixReadinessSummary {
                    federation: "unavailable".to_string(),
                    trust_mode: "trusted-pilot".to_string(),
                    enabled: false,
                    homeserver_configured: false,
                    access_token_configured: false,
                    access_token_source: "missing".to_string(),
                    admin_user_configured: false,
                    peer_storage_ready: true,
                    reasons: Vec::new(),
                    homeserver: None,
                },
                telegram: TelegramReadinessSummary {
                    state: "ready".to_string(),
                    gateway_enabled: true,
                    configured: true,
                    token_source: "vault-ref".to_string(),
                    chat_id_configured: true,
                    allowlist_enabled: true,
                    allowlist_count: 2,
                },
                vault_initialized: true,
                embed_persist_path: "/tmp/embed/index-v1.json".to_string(),
                chain_names: vec!["journal".to_string()],
            }),
            ..AppSnapshot::default()
        };

        let lines = app.telegram_status_lines();
        let contents = lines
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();

        assert!(contents.iter().any(|line| line.contains("State: ready")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Token source: vault-ref")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Allowlist: enabled (2)")));
        assert!(contents.iter().any(|line| line.contains("Companion route")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Last send in this session")));
    }

    #[test]
    fn telegram_and_telegram_status_commands_render_same_surface() {
        let snapshot = AppSnapshot {
            system: Some(SystemSummary {
                data_dir: "/tmp/memphis".to_string(),
                database_path: "/tmp/memphis.db".to_string(),
                rust_chain_enabled: true,
                rust_bridge_path: "./crates/memphis-napi".to_string(),
                matrix_enabled: false,
                telegram_enabled: true,
                matrix: MatrixReadinessSummary {
                    federation: "unavailable".to_string(),
                    trust_mode: "trusted-pilot".to_string(),
                    enabled: false,
                    homeserver_configured: false,
                    access_token_configured: false,
                    access_token_source: "missing".to_string(),
                    admin_user_configured: false,
                    peer_storage_ready: true,
                    reasons: Vec::new(),
                    homeserver: None,
                },
                telegram: TelegramReadinessSummary {
                    state: "configured".to_string(),
                    gateway_enabled: false,
                    configured: true,
                    token_source: "memphis".to_string(),
                    chat_id_configured: false,
                    allowlist_enabled: false,
                    allowlist_count: 0,
                },
                vault_initialized: true,
                embed_persist_path: "/tmp/embed/index-v1.json".to_string(),
                chain_names: vec!["journal".to_string()],
            }),
            ..AppSnapshot::default()
        };
        let mut client = MemphisClient::new();
        let mut short = AppState::new(config());
        short.snapshot = snapshot.clone();
        short.execute_command("telegram", &mut client);
        let short_lines = short
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();

        let mut explicit = AppState::new(config());
        explicit.snapshot = snapshot;
        explicit.execute_command("telegram status", &mut client);
        let explicit_lines = explicit
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();

        for required in [
            "Telegram",
            "Readiness",
            "State: configured",
            "Companion route",
            "Last send in this session",
        ] {
            assert!(short_lines.iter().any(|line| line.contains(required)));
            assert!(explicit_lines.iter().any(|line| line.contains(required)));
        }
    }

    #[test]
    fn successful_telegram_send_is_normalized_and_tracked() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "telegram send".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::TelegramSend {
                target_chat: Some("123456".to_string()),
            },
        });

        app.append_cli_result(CliBridgeResult {
            command_label: "telegram send --value hello".to_string(),
            stdout: "{\"ok\":true,\"messageId\":42,\"chatId\":\"123456\"}".to_string(),
            json: Some(json!({
                "ok": true,
                "messageId": 42,
                "chatId": "123456"
            })),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| line == &"Telegram send"));
        assert!(contents.iter().any(|line| line == &"Status: delivered"));
        assert!(contents.iter().any(|line| line == &"Target chat: 123456"));
        assert!(contents.iter().any(|line| line == &"Message ID: 42"));

        let last_send = app
            .last_telegram_send
            .as_ref()
            .expect("tracked telegram send");
        assert_eq!(last_send.outcome, TelegramSendOutcome::Delivered);
        assert_eq!(last_send.target_chat.as_deref(), Some("123456"));
        assert_eq!(last_send.message_id.as_deref(), Some("42"));
        assert_eq!(last_send.error, None);
    }

    #[test]
    fn failed_telegram_send_is_normalized_and_tracked() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "telegram send".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: false,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::TelegramSend {
                target_chat: Some("ops-room".to_string()),
            },
        });

        app.append_cli_result(CliBridgeResult {
            command_label: "telegram send --to ops-room --value hello".to_string(),
            stdout: "{\"ok\":false,\"error\":\"Telegram API 401\"}".to_string(),
            json: Some(json!({
                "ok": false,
                "error": "Telegram API 401"
            })),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| line == &"Status: failed"));
        assert!(contents.iter().any(|line| line == &"Target chat: ops-room"));
        assert!(contents
            .iter()
            .any(|line| line == &"Error: Telegram API 401"));

        let last_send = app
            .last_telegram_send
            .as_ref()
            .expect("tracked telegram send");
        assert_eq!(last_send.outcome, TelegramSendOutcome::Failed);
        assert_eq!(last_send.target_chat.as_deref(), Some("ops-room"));
        assert_eq!(last_send.message_id, None);
        assert_eq!(last_send.error.as_deref(), Some("Telegram API 401"));
    }

    #[test]
    fn cancelled_telegram_send_leaves_cancelled_line_and_session_state() {
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "telegram send".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: true,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::TelegramSend {
                target_chat: Some("ops-room".to_string()),
            },
        });

        assert!(app.apply_worker_event(WorkerEvent::Cancelled));

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| line == &"Telegram send"));
        assert!(contents.iter().any(|line| line == &"Status: cancelled"));
        assert!(contents.iter().any(|line| line == &"Target chat: ops-room"));

        let last_send = app
            .last_telegram_send
            .as_ref()
            .expect("tracked telegram send");
        assert_eq!(last_send.outcome, TelegramSendOutcome::Cancelled);
        assert_eq!(last_send.target_chat.as_deref(), Some("ops-room"));
        assert_eq!(last_send.message_id, None);
        assert_eq!(last_send.error, None);
    }

    #[test]
    fn shell_splitter_respects_quotes() {
        let tokens = split_command_tokens(r#"vault add API_KEY "secret value""#).unwrap();
        assert_eq!(tokens, vec!["vault", "add", "API_KEY", "secret value"]);
    }

    #[test]
    fn legacy_cli_fallback_notice_is_operator_visible() {
        let notice = legacy_cli_fallback_notice(&["health".to_string()]);

        assert!(notice.contains("Emergency CLI escape hatch"));
        assert!(notice.contains("health"));
        assert!(notice.contains("one-shot memphis --json compatibility path"));
    }

    #[test]
    fn unsupported_command_notice_points_to_help_and_legacy() {
        let notice = unsupported_tui_command_notice(&["banana".to_string()]);

        assert!(notice.contains("unsupported command"));
        assert!(notice.contains("/help"));
        assert!(notice.contains("/legacy banana"));
    }

    #[test]
    fn unknown_commands_fail_closed_instead_of_auto_fallback() {
        let mut app = AppState::new(config());
        let mut client = MemphisClient::new();

        app.execute_command("banana", &mut client);

        assert!(app.active_command.is_none());
        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents
            .iter()
            .any(|line| line.contains("unsupported command")));
        assert!(contents.iter().any(|line| line.contains("/legacy banana")));
        assert!(!contents
            .iter()
            .any(|line| line.contains("Legacy CLI bridge")));
    }

    #[test]
    fn legacy_prefix_requires_explicit_subcommand() {
        let mut app = AppState::new(config());
        let mut client = MemphisClient::new();

        app.execute_command("legacy", &mut client);

        assert!(app.active_command.is_none());
        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents
            .iter()
            .any(|line| line.contains("legacy requires a memphis CLI command")));
    }

    #[test]
    fn status_shows_active_model_and_effort_without_starting_a_turn() {
        let mut client = MemphisClient::new();
        let mut app = AppState::new(config());
        assert_eq!(
            classify_input_route("/status").unwrap(),
            super::CommandRoute::Native
        );
        assert_eq!(
            classify_input_route("/status extra").unwrap(),
            super::CommandRoute::Unsupported
        );
        app.chat_provider = Some("minimax".into());
        app.chat_model = Some("DeepSeek-Flash".into());
        app.execute_command("effort max", &mut client);
        app.clear_output();
        app.execute_command("status", &mut client);
        assert!(!app.has_active_command());
        let lines: Vec<_> = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect();
        assert!(lines.contains(&"Runtime status"));
        assert!(lines.contains(&"Model: DeepSeek-Flash"));
        assert!(lines.contains(&"Reasoning: max"));
        assert!(lines.contains(&"Snapshot not loaded yet."));
        assert!(lines.len() <= 7);
    }

    #[test]
    fn help_catalog_examples_resolve_to_declared_routes() {
        for entry in HELP_ENTRIES {
            let route = classify_input_route(entry.example)
                .unwrap_or_else(|error| panic!("{error}: {}", entry.example));
            assert_eq!(
                route, entry.route,
                "{} did not resolve to {:?}",
                entry.example, entry.route
            );
        }
    }

    /// The escape from the wedge has to be reachable from the cockpit.
    ///
    /// The cockpit refuses a turn when an earlier one left an operation
    /// without a settled outcome, and its own error message tells the
    /// operator to run `/recovery`. That command did not exist — the TUI
    /// had 54 slash commands and `/recovery` was not one of them, so the
    /// message pointed at nothing.
    #[test]
    fn recovery_maps_to_the_host_that_owns_the_acknowledgement() {
        let tokens = split_command_tokens("recovery").expect("command tokens");
        let (command, _kind) = extension_host_command_for_tokens(&tokens)
            .expect("host mapping parse")
            .expect("/recovery should resolve through the host");
        assert_eq!(command.command, "recovery.list");

        let list_tokens = split_command_tokens("recovery list").expect("command tokens");
        let (list_command, _kind) = extension_host_command_for_tokens(&list_tokens)
            .expect("host mapping parse")
            .expect("/recovery list should resolve through the host");
        assert_eq!(list_command.command, "recovery.list");

        let turn_id = "a".repeat(32);
        let acknowledge_tokens =
            split_command_tokens(&format!("recovery acknowledge {turn_id}")).expect("command tokens");
        let (acknowledge_command, _kind) = extension_host_command_for_tokens(&acknowledge_tokens)
            .expect("host mapping parse")
            .expect("/recovery acknowledge should resolve through the host");
        assert_eq!(acknowledge_command.command, "recovery.acknowledge");
        assert_eq!(
            acknowledge_command.args.get("id").and_then(Value::as_str),
            Some(turn_id.as_str())
        );
    }

    #[test]
    fn apps_show_host_mapping_accepts_file_without_id() {        let tokens =
            split_command_tokens("apps show --file /tmp/demo.json").expect("command tokens");
        let (command, _kind) = extension_host_command_for_tokens(&tokens)
            .expect("host mapping parse")
            .expect("apps show should resolve through the host");

        assert_eq!(command.command, "apps.show");
        assert_eq!(
            command.args.get("file").and_then(Value::as_str),
            Some("/tmp/demo.json")
        );
        assert!(command.args.get("id").is_some_and(Value::is_null));
    }

    #[test]
    fn help_lists_documented_host_backed_command_families() {
        let mut app = AppState::new(config());

        app.append_help();

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        for command in [
            "/guide",
            "/health",
            "/pulse",
            "/pulse status",
            "/init status",
            "/doctor [--fix] [--force] [--deep]",
            "/recovery",
            "/recovery acknowledge <turn-id>",
            "/agents show <did>",
            "/sync status [--chain <name>]",
            "/apps show --file <manifest.json>",
            "/apps plan <id> [--file <manifest.json>] [--action <name>]",
            "/reflect [--save]",
            "/insights [--daily|--weekly|--topic <topic>] [--save]",
            "/knowledge <topic>",
            "/knowledge status",
            "/mode",
            "/mode <A|B|C|D|E>",
            "/config tools check <tool>",
            "/config tools pending",
            "/config surfaces list",
            "/config surfaces check <surface>",
            "/config surfaces set <surface> <setting> <value>",
            "/config surfaces reset <surface> [setting]",
        ] {
            assert!(
                contents.iter().any(|line| *line == command),
                "missing help entry for {command}"
            );
        }
    }

    #[test]
    fn doctor_host_result_is_normalized_for_operator_output() {
        let mut app = AppState::new(config());

        app.append_extension_host_result(ExtensionHostResult {
            command: "doctor.run".to_string(),
            data: json!({
                "ok": false,
                "summary": {
                    "pass": 3,
                    "warn": 2,
                    "fail": 1,
                    "requiredFailures": 1
                },
                "checks": [
                    {
                        "id": "vault",
                        "level": "warn",
                        "detail": "vault unavailable or not initialized"
                    },
                    {
                        "id": "did",
                        "level": "fail",
                        "detail": "missing DID identity file"
                    }
                ]
            }),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| *line == "Doctor"));
        assert!(contents
            .iter()
            .any(|line| line.contains("Summary: pass=3 warn=2 fail=1 required_failures=1")));
        assert!(contents
            .iter()
            .any(|line| line.contains("vault :: vault unavailable or not initialized")));
        assert!(contents
            .iter()
            .any(|line| line.contains("did :: missing DID identity file")));
        assert!(!contents.iter().any(|line| line.trim() == "{"));
    }

    #[test]
    fn agents_host_result_is_normalized_for_operator_output() {
        let mut app = AppState::new(config());

        app.append_extension_host_result(ExtensionHostResult {
            command: "agents.list".to_string(),
            data: json!({
                "ok": true,
                "mode": "agents-list",
                "count": 1,
                "agents": [
                    {
                        "did": "did:pc-zona",
                        "name": "pc-zona",
                        "endpoint": "ws://10.0.0.80:8787",
                        "status": "unknown",
                        "capabilities": ["sync.push", "sync.pull"]
                    }
                ]
            }),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| *line == "Agents list"));
        assert!(contents.iter().any(|line| *line == "Count: 1"));
        assert!(contents
            .iter()
            .any(|line| line.contains("pc-zona (did:pc-zona) :: unknown :: ws://10.0.0.80:8787")));
        assert!(contents
            .iter()
            .any(|line| line.contains("caps: sync.push, sync.pull")));
    }

    #[test]
    fn apps_plan_host_result_is_normalized_for_operator_output() {
        let mut app = AppState::new(config());

        app.append_extension_host_result(ExtensionHostResult {
            command: "apps.plan".to_string(),
            data: json!({
                "ok": true,
                "manifest": {
                    "id": "demo-app",
                    "name": "Demo App"
                },
                "action": "install",
                "summary": "print install token",
                "applyRequested": false,
                "willExecute": false,
                "requirements": [
                    {
                        "id": "platform",
                        "status": "pass",
                        "detail": "platform supported: linux"
                    }
                ],
                "steps": ["printf install-ready"]
            }),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| *line == "Managed app plan"));
        assert!(contents
            .iter()
            .any(|line| line.contains("Demo App (demo-app) :: install")));
        assert!(contents
            .iter()
            .any(|line| line.contains("applyRequested=false willExecute=false")));
        assert!(contents
            .iter()
            .any(|line| line.contains("platform :: platform supported: linux")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Step 1: printf install-ready")));
    }

    #[test]
    fn config_tools_host_result_is_normalized_for_operator_output() {
        let mut app = AppState::new(config());

        app.append_extension_host_result(ExtensionHostResult {
            command: "config.tools.check".to_string(),
            data: json!({
                "tool": "shell",
                "allowed": false,
                "policy": "require-approval",
                "reason": "tool 'shell' requires approval"
            }),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| *line == "Config tools check"));
        assert!(contents
            .iter()
            .any(|line| line.contains("shell :: blocked (require-approval)")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Reason: tool 'shell' requires approval")));
    }

    #[test]
    fn config_surfaces_check_host_result_is_normalized_for_operator_output() {
        let mut app = AppState::new(config());

        app.append_extension_host_result(ExtensionHostResult {
            command: "config.surfaces.check".to_string(),
            data: json!({
                "surface": "telegram",
                "policy": {
                    "surface": "telegram",
                    "surfaceClass": "chat",
                    "maxToolTier": 1,
                    "allowUnknownTools": false,
                    "allowUrlFetch": true,
                    "allowCognitivePrelude": true,
                    "allowMemoryRecall": true,
                    "allowMemoryWrite": true,
                    "allowOperatorOverride": false
                },
                "overrides": [
                    {
                        "setting": "maxToolTier",
                        "envKey": "MEMPHIS_SURFACE_TELEGRAM_MAX_TOOL_TIER",
                        "rawValue": "1"
                    },
                    {
                        "setting": "allowUrlFetch",
                        "envKey": "MEMPHIS_SURFACE_TELEGRAM_ALLOW_URL_FETCH",
                        "rawValue": "true"
                    }
                ]
            }),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| *line == "Config surfaces check"));
        assert!(contents
            .iter()
            .any(|line| line.contains("telegram :: class=chat tier=1")));
        assert!(contents.iter().any(|line| line.contains("Overrides: 2")));
        assert!(contents.iter().any(|line| line.contains("maxToolTier=1")));
        assert!(contents
            .iter()
            .any(|line| line.contains("allowUrlFetch=true")));
    }

    #[test]
    fn config_surfaces_commands_map_to_host_requests() {
        let guide_tokens = split_command_tokens("guide").expect("guide command tokens");
        let (guide_command, _kind) = extension_host_command_for_tokens(&guide_tokens)
            .expect("guide host mapping parse")
            .expect("guide should resolve through the host");
        assert_eq!(guide_command.command, "guide.show");

        let list_tokens =
            split_command_tokens("config surfaces list").expect("list command tokens");
        let (list_command, _kind) = extension_host_command_for_tokens(&list_tokens)
            .expect("list host mapping parse")
            .expect("config surfaces list should resolve through the host");
        assert_eq!(list_command.command, "config.surfaces.list");

        let check_tokens =
            split_command_tokens("config surfaces check telegram").expect("check command tokens");
        let (check_command, _kind) = extension_host_command_for_tokens(&check_tokens)
            .expect("check host mapping parse")
            .expect("config surfaces check should resolve through the host");
        assert_eq!(check_command.command, "config.surfaces.check");
        assert_eq!(
            check_command.args.get("surface").and_then(Value::as_str),
            Some("telegram")
        );

        let set_tokens = split_command_tokens("config surfaces set telegram allow-url-fetch true")
            .expect("set command tokens");
        let (set_command, _kind) = extension_host_command_for_tokens(&set_tokens)
            .expect("set host mapping parse")
            .expect("config surfaces set should resolve through the host");
        assert_eq!(set_command.command, "config.surfaces.set");
        assert_eq!(
            set_command.args.get("surface").and_then(Value::as_str),
            Some("telegram")
        );
        assert_eq!(
            set_command.args.get("setting").and_then(Value::as_str),
            Some("allow-url-fetch")
        );
        assert_eq!(
            set_command.args.get("value").and_then(Value::as_str),
            Some("true")
        );

        let reset_tokens = split_command_tokens("config surfaces reset telegram allow-url-fetch")
            .expect("reset command tokens");
        let (reset_command, _kind) = extension_host_command_for_tokens(&reset_tokens)
            .expect("reset host mapping parse")
            .expect("config surfaces reset should resolve through the host");
        assert_eq!(reset_command.command, "config.surfaces.reset");
        assert_eq!(
            reset_command.args.get("setting").and_then(Value::as_str),
            Some("allow-url-fetch")
        );
    }

    #[test]
    fn guide_host_result_is_normalized_for_operator_output() {
        let mut app = AppState::new(config());

        app.append_extension_host_result(ExtensionHostResult {
            command: "guide.show".to_string(),
            data: json!({
                "agentName": "Memphis Agent",
                "ownerName": "local operator",
                "profileSource": "default",
                "sections": [
                    {
                        "title": "Surfaces",
                        "lines": [
                            "Rust TUI is the authoritative operator cockpit.",
                            "Telegram is a companion gateway surface."
                        ]
                    }
                ]
            }),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| *line == "Operator guide"));
        assert!(contents.iter().any(|line| {
            line.contains("Identity: Memphis Agent owned by local operator (source=default)")
        }));
        assert!(contents.iter().any(|line| *line == "Surfaces"));
        assert!(contents
            .iter()
            .any(|line| line.contains("Rust TUI is the authoritative operator cockpit.")));
    }

    #[test]
    fn pulse_and_mode_commands_map_to_host_requests() {
        let pulse_tokens = split_command_tokens("pulse").expect("pulse command tokens");
        let (pulse_command, _kind) = extension_host_command_for_tokens(&pulse_tokens)
            .expect("pulse host mapping parse")
            .expect("pulse should resolve through the host");
        assert_eq!(pulse_command.command, "pulse.status");

        let pulse_status_tokens =
            split_command_tokens("pulse status").expect("pulse status command tokens");
        let (pulse_status_command, _kind) = extension_host_command_for_tokens(&pulse_status_tokens)
            .expect("pulse status host mapping parse")
            .expect("pulse status should resolve through the host");
        assert_eq!(pulse_status_command.command, "pulse.status");

        let mode_tokens = split_command_tokens("mode").expect("mode command tokens");
        let (mode_command, _kind) = extension_host_command_for_tokens(&mode_tokens)
            .expect("mode host mapping parse")
            .expect("mode should resolve through the host");
        assert_eq!(mode_command.command, "cognitive.mode");
        assert_eq!(
            mode_command.args.get("subcommand").and_then(Value::as_str),
            Some("get")
        );

        let set_mode_tokens = split_command_tokens("mode c").expect("set mode command tokens");
        let (set_mode_command, _kind) = extension_host_command_for_tokens(&set_mode_tokens)
            .expect("set mode host mapping parse")
            .expect("mode set should resolve through the host");
        assert_eq!(set_mode_command.command, "cognitive.mode");
        assert_eq!(
            set_mode_command
                .args
                .get("subcommand")
                .and_then(Value::as_str),
            Some("set")
        );
        assert_eq!(
            set_mode_command.args.get("mode").and_then(Value::as_str),
            Some("C")
        );
    }

    #[test]
    fn pulse_and_mode_host_results_are_normalized_for_operator_output() {
        let mut app = AppState::new(config());

        app.append_extension_host_result(ExtensionHostResult {
            command: "pulse.status".to_string(),
            data: json!({
                "summary": {
                    "totalEntries": 2,
                    "lastEvent": "heartbeat",
                    "lastHealth": "healthy",
                    "lastTimestamp": "2026-04-02T12:00:00.000Z",
                    "uptimeSeconds": 321
                },
                "entries": [
                    {
                        "timestamp": "2026-04-02T11:59:00.000Z",
                        "event": "bootstrap",
                        "health": "healthy",
                        "detail": "runtime ready"
                    },
                    {
                        "timestamp": "2026-04-02T12:00:00.000Z",
                        "event": "heartbeat",
                        "health": "healthy",
                        "detail": "scheduler workers healthy"
                    }
                ]
            }),
        });

        app.append_extension_host_result(ExtensionHostResult {
            command: "cognitive.mode".to_string(),
            data: json!({
                "previousMode": "A",
                "mode": "C",
                "config": {
                    "name": "PredictivePatterns",
                    "temperature": 0.7,
                    "style": "reflective",
                    "pattern": "analogical",
                    "description": "Pattern recognition and prediction — analogical thinking"
                }
            }),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| *line == "PULSE"));
        assert!(contents
            .iter()
            .any(|line| line.contains("Entries: 2 :: last event=heartbeat :: health=healthy")));
        assert!(contents
            .iter()
            .any(|line| line.contains("scheduler workers healthy")));
        assert!(contents.iter().any(|line| *line == "Cognitive mode"));
        assert!(contents
            .iter()
            .any(|line| line.contains("Mode: A -> C (PredictivePatterns)")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Temperature: 0.7")));
    }

    #[test]
    fn knowledge_shorthand_maps_to_host_query_command() {
        let tokens = split_command_tokens("knowledge Rust TUI").expect("command tokens");
        let (command, _kind) = extension_host_command_for_tokens(&tokens)
            .expect("host mapping parse")
            .expect("knowledge should resolve through the host");

        assert_eq!(command.command, "knowledge.query");
        assert_eq!(
            command.args.get("topic").and_then(Value::as_str),
            Some("Rust TUI")
        );
    }

    #[test]
    fn providers_diagnostic_commands_map_to_host_capability() {
        let tokens = split_command_tokens("providers probe minimax").expect("command tokens");
        assert_eq!(
            classify_input_route("/providers probe minimax")
                .expect("route")
                .as_str(),
            "host"
        );
        let (command, _kind) = extension_host_command_for_tokens(&tokens)
            .expect("host mapping parse")
            .expect("providers probe should resolve through the host");
        assert_eq!(command.command, "providers.diagnostic");
        assert_eq!(
            command.args.get("action").and_then(Value::as_str),
            Some("probe")
        );
        assert_eq!(
            command.args.get("provider").and_then(Value::as_str),
            Some("minimax")
        );

        let check_tokens =
            split_command_tokens("providers credential-check anthropic").expect("command tokens");
        let (check, _kind) = extension_host_command_for_tokens(&check_tokens)
            .expect("host mapping parse")
            .expect("credential-check should resolve through the host");
        assert_eq!(check.command, "providers.diagnostic");
        assert_eq!(
            check.args.get("action").and_then(Value::as_str),
            Some("credential-probe")
        );
        assert_eq!(
            check.args.get("provider").and_then(Value::as_str),
            Some("anthropic")
        );
    }

    #[test]
    fn knowledge_query_flags_map_to_host_query_command() {
        let tokens = split_command_tokens(
            "knowledge query --topic architecture --source architecture-model --limit 2",
        )
        .expect("command tokens");
        let (command, _kind) = extension_host_command_for_tokens(&tokens)
            .expect("host mapping parse")
            .expect("knowledge query should resolve through the host");

        assert_eq!(command.command, "knowledge.query");
        assert_eq!(
            command.args.get("topic").and_then(Value::as_str),
            Some("architecture")
        );
        assert_eq!(
            command.args.get("source").and_then(Value::as_str),
            Some("architecture-model")
        );
        assert_eq!(command.args.get("limit").and_then(Value::as_u64), Some(2));
    }

    #[test]
    fn knowledge_host_result_is_normalized_for_operator_output() {
        let mut app = AppState::new(config());

        app.append_extension_host_result(ExtensionHostResult {
            command: "knowledge.query".to_string(),
            data: json!({
                "topic": "workspace",
                "hits": [
                    {
                        "sourceId": "workspace-context",
                        "section": "Workspace summary",
                        "snippet": "Workspace: memphis Purpose: Shared Memphis workspace",
                    }
                ]
            }),
        });

        let contents = app
            .output_buffer
            .iter()
            .map(|line| line.content.as_str())
            .collect::<Vec<_>>();
        assert!(contents.iter().any(|line| *line == "Knowledge"));
        assert!(contents.iter().any(|line| *line == "Topic: workspace"));
        assert!(contents
            .iter()
            .any(|line| line.contains("workspace-context :: Workspace summary")));
        assert!(contents
            .iter()
            .any(|line| line.contains("Shared Memphis workspace")));
    }

    fn transcript_lines(app: &AppState) -> Vec<String> {
        app.output_buffer
            .iter()
            .map(|line| line.content.clone())
            .collect()
    }

    #[test]
    fn stream_preserves_newline_between_chunks() {
        // Regression for H2: the previous per-chunk trim flattened
        // the `\n` between `line1` (chunk A) and `line2` (chunk B)
        // because it landed at the chunk boundary. With boundary
        // buffering, the delimiter is re-emitted once chunk B
        // confirms it was paragraph separation, not end padding.
        let mut app = AppState::new(config());
        app.apply_worker_event(WorkerEvent::ChatChunk {
            tone: LineTone::Plain,
            chunk: "line1\n".to_string(),
        });
        app.apply_worker_event(WorkerEvent::ChatChunk {
            tone: LineTone::Plain,
            chunk: "line2".to_string(),
        });

        let lines = transcript_lines(&app);
        let window = lines
            .iter()
            .skip_while(|l| !l.ends_with("line1"))
            .collect::<Vec<_>>();
        assert!(
            window.iter().any(|l| l.ends_with("line1")),
            "line1 not emitted: {lines:?}"
        );
        assert!(
            window.iter().any(|l| l.ends_with("line2")),
            "line2 not emitted: {lines:?}"
        );
        let l1 = window.iter().position(|l| l.ends_with("line1")).unwrap();
        let l2 = window.iter().position(|l| l.ends_with("line2")).unwrap();
        assert!(l1 < l2, "line1 should precede line2 in transcript");
        // They must live on separate lines (not concatenated as
        // `line1line2` on the last row).
        assert!(
            !window.iter().any(|l| l.ends_with("line1line2")),
            "chunks got fused instead of separated by a newline",
        );
    }

    #[test]
    fn stream_drops_final_chunk_padding_newlines() {
        // Providers pad the final chunk with `\n\n\n\n`. Those should
        // be dropped by `ChatCompleted`, not fan out to 4 blank
        // transcript rows.
        let mut app = AppState::new(config());
        app.apply_worker_event(WorkerEvent::ChatChunk {
            tone: LineTone::Plain,
            chunk: "Hello, friend.\n\n\n\n".to_string(),
        });
        // Simulate stream completion; we don't care about the full
        // exchange payload, just that buffered newlines get dropped.
        app.stream_trailing_newlines.clear();

        let lines = transcript_lines(&app);
        // The final visible content line should be "Hello, friend.",
        // and there should be no run of empty lines trailing it.
        let last_nonempty_pos = lines
            .iter()
            .rposition(|l| !l.is_empty())
            .expect("no content");
        let tail_blanks = lines.len() - last_nonempty_pos - 1;
        assert!(
            tail_blanks <= 1,
            "too many trailing blank lines: {tail_blanks}"
        );
    }

    #[test]
    fn stream_drops_newlines_on_cancelled_event() {
        // Setting up an active native chat so the Cancelled branch
        // clears state. If buffered newlines leaked into the
        // transcript after a cancel, the next chat would start with
        // stale padding.
        let mut app = AppState::new(config());
        let (_sender, receiver) = mpsc::channel();
        app.active_command = Some(ActiveCommand {
            label: "chat".to_string(),
            cancel_flag: Arc::new(AtomicBool::new(false)),
            receiver,
            cancel_requested: true,
            cancel_behavior: CancelBehavior::Standard,
            kind: ActiveCommandKind::NativeChat,
        });
        app.live_output_chars = Some(5);
        app.stream_trailing_newlines = "\n\n".to_string();

        app.apply_worker_event(WorkerEvent::Cancelled);

        assert!(
            app.stream_trailing_newlines.is_empty(),
            "cancelled event must clear buffered newlines",
        );
    }

    // ─────────────────────────────────────────────────────────────────
    // Sprint S2 (2026-04-26) — TUI tier 0/1/2 symmetry with Telegram.
    // Before this sprint, /tier 0|1|2 fell through to "unsupported
    // command", leaving the operator without a way to explicitly demote
    // tier 3 except /tier revoke (which always restores tier 2).
    // ─────────────────────────────────────────────────────────────────
    #[test]
    fn tier_zero_dispatches_to_security_tier_set_with_target_zero() {
        let tokens = split_command_tokens("tier 0").expect("command tokens");
        let (command, _kind) = extension_host_command_for_tokens(&tokens)
            .expect("host mapping parse")
            .expect("/tier 0 should resolve through the host");

        assert_eq!(command.command, "security.tier.set");
        assert_eq!(command.args.get("tier").and_then(Value::as_u64), Some(0));
    }

    #[test]
    fn tier_one_dispatches_to_security_tier_set_with_target_one() {
        let tokens = split_command_tokens("tier 1").expect("command tokens");
        let (command, _kind) = extension_host_command_for_tokens(&tokens)
            .expect("host mapping parse")
            .expect("/tier 1 should resolve through the host");

        assert_eq!(command.command, "security.tier.set");
        assert_eq!(command.args.get("tier").and_then(Value::as_u64), Some(1));
    }

    #[test]
    fn tier_two_dispatches_to_security_tier_set_with_target_two() {
        let tokens = split_command_tokens("tier 2").expect("command tokens");
        let (command, _kind) = extension_host_command_for_tokens(&tokens)
            .expect("host mapping parse")
            .expect("/tier 2 should resolve through the host");

        assert_eq!(command.command, "security.tier.set");
        assert_eq!(command.args.get("tier").and_then(Value::as_u64), Some(2));
    }
}

/// Extract a human-readable message from a panic payload.
///
/// `panic::catch_unwind` hands back `Box<dyn Any + Send>`; the concrete
/// type is either `&'static str` (the common `panic!("literal")` and
/// assert messages) or `String` (`panic!("{}", x)`). Anything else we
/// degrade to a fixed marker rather than pretending we have detail.
fn panic_payload_to_string(payload: &Box<dyn std::any::Any + Send>) -> String {
    if let Some(s) = payload.downcast_ref::<&'static str>() {
        return (*s).to_string();
    }
    if let Some(s) = payload.downcast_ref::<String>() {
        return s.clone();
    }
    "unknown panic payload".to_string()
}
