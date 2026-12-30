//! Content-free estimates for the final request. Provider usage remains separate.
use crate::provider::{ChatMessage, ChatToolDefinition};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PromptEstimate {
    pub system: u64,
    pub memory: u64,
    pub history: u64,
    pub request: u64,
    pub schemas: u64,
    pub tool_output: u64,
}

fn estimate(text: &str) -> u64 {
    (text.chars().count() as u64).div_ceil(3)
}

pub(crate) fn segments(
    system: Option<&str>,
    messages: &[ChatMessage],
    tools: &[ChatToolDefinition],
) -> PromptEstimate {
    let prompt = system.unwrap_or_default();
    let memory = prompt
        .split_once("<soul_memory>")
        .and_then(|(_, tail)| tail.split_once("</soul_memory>"))
        .map(|(value, _)| estimate(value))
        .unwrap_or_default();
    let mut usage = PromptEstimate {
        memory,
        system: estimate(prompt).saturating_sub(memory),
        schemas: if tools.is_empty() {
            0
        } else {
            estimate(&serde_json::to_string(tools).unwrap_or_default())
        },
        ..Default::default()
    };
    let latest = messages
        .iter()
        .rposition(|msg| matches!(msg, ChatMessage::User { .. }));
    for (index, message) in messages.iter().enumerate() {
        let value = estimate(message.content());
        match message {
            ChatMessage::Tool { .. } => usage.tool_output += value,
            ChatMessage::User { .. } if latest == Some(index) => usage.request += value,
            ChatMessage::Assistant { tool_calls, .. } if !tool_calls.is_empty() => {
                usage.history +=
                    value + estimate(&serde_json::to_string(tool_calls).unwrap_or_default());
            }
            _ => usage.history += value,
        }
    }
    usage
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn large_multilingual_tool_result_is_separate_from_memory_and_request() {
        let input = vec![
            ChatMessage::User {
                content: "old".into(),
            },
            ChatMessage::Tool {
                tool_call_id: "a".into(),
                content: "żół".repeat(105000),
            },
            ChatMessage::User {
                content: "now".into(),
            },
        ];
        let result = segments(Some("sys<soul_memory>abc</soul_memory>"), &input, &[]);
        assert_eq!(
            (
                result.memory,
                result.history,
                result.request,
                result.tool_output
            ),
            (1, 1, 1, 105000)
        );
        assert!(!serde_json::to_string(&result).unwrap().contains("żół"));
    }
}
