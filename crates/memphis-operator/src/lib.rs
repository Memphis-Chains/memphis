mod chain_write_lock;
mod chat;
mod prompt_estimate;
pub use prompt_estimate::PromptEstimate;
mod chat_basal;
mod chat_basal_prompt;
mod chat_context_guard;
mod chat_cutover;
mod chat_guards;
mod chat_lease;
mod chat_memory;
mod chat_operations;
mod chat_prompt;
pub mod chat_rotation_head;
mod chat_self_modify;
mod chat_session;
mod chat_streaming;
mod chat_tool_catalog;
mod chat_tool_contract;
mod chat_tool_executor;
mod code_read_range;
mod config;
mod context;
mod openai_codex;
mod provider;
mod provider_breaker;
mod provider_budget;
mod runtime;
pub mod sink_retry;
pub mod sink_status;
mod ssrf_guard;
mod telemetry;
mod text_truncation;
mod think_stripper;
pub mod tool_api;
mod writer_admission;

pub use chat::{ChatExchange, ChatSessionView, ChatTranscriptEntry, JournalWriteResult};
pub use chat_basal::normalize_classify_criteria;
pub use chat_basal_prompt::BasalPromptClassification;
pub use chat_cutover::{
    acknowledge_unknown as conversation_cutover_acknowledge_unknown,
    activation_health as conversation_cutover_health,
    recovery_review as conversation_cutover_recovery_review,
};
pub use config::OperatorConfig;
pub use provider::{
    normalize_minimax_reasoning_effort, ChatMessage, ChatRequestOptions, ChatStreamEvent,
    ChatToolCall, ChatToolDefinition, MinimaxFlash, ModelCapabilitySummary, ProviderStatus,
    StreamReadStats, TokenUsageSummary, MINIMAX_DEFAULT_REASONING_EFFORT,
    MINIMAX_REASONING_EFFORT_LEVELS,
};
pub use runtime::{
    CaseItem, CaseSummary, ExactSearchHit, MatrixReadinessSummary, MemoryQueryResult,
    MemorySummary, OperatorError, OperatorRuntime, OperatorSnapshot, OverviewSummary, SearchMode,
    SemanticSearchHit, SessionItem, SessionSummary, SystemSummary, TelegramReadinessSummary,
    VaultEntryMetadata, VaultSecretView, VaultSummary,
};
pub use text_truncation::{truncate_on_char_boundary, truncate_with_ellipsis};
pub use tool_api::{native_tool_catalog, pending_evolve_requests, run_native_tool, NativeToolInfo};
pub use writer_admission::verify_writer_admission;
pub mod brave_search;
pub mod code_read;
/// The chain directory names the verifier may open — a plain chain or an
/// archive of one. Exported so the contract test can check the native arm
/// against `tests/fixtures/chain-verify-contract.json`, the same fixture
/// the TypeScript arm is checked against.
pub use chat_memory::{
    is_chain_backup_directory, is_scannable_chain_directory_name, normalize_case_append_input,
};
/// The chains a tool may append to when the operator names one explicitly.
///
/// Exported so the contract test can check the native arm against
/// `tests/fixtures/journal-target-chains-contract.json`, the same fixture
/// the TypeScript arm is checked against. The fixture is what stops the
/// two copies of this list from drifting apart.
pub use chat_memory::{is_journal_target_chain, JOURNAL_TARGET_CHAINS};
/// The rotation head contract — the marker that lets a rotated chain
/// prove that it continues an archived prefix.
///
/// Exported so the contract test can check the native arm against
/// `tests/fixtures/chain-rotation-head-contract.json`, the same fixture
/// the TypeScript arm is checked against.
pub use chat_rotation_head::{is_valid_chain_start, parse_chain_rotation_head, ChainRotationHead};
/// The self-modify request contract — the registry's five arguments, the
/// rules they obey and the canonical payload they become.
///
/// Exported so the contract test can check the native arm against
/// `tests/fixtures/self-modify-contract.json`, the same fixture the
/// TypeScript arm is checked against.
pub use chat_self_modify::{canonical_self_modify_request, SelfModifyRequest};
pub use code_read::{
    assert_not_blocked, assert_not_write_blocked, assert_within_read_roots, assert_within_roots,
    resolve_path, split_lines,
};
pub use code_read_range::{resolve_code_read_range, CodeReadRange};
