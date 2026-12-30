use super::{post_json, OperatorConfig};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone)]
pub(super) struct Limits {
    configured: u32,
    output: u32,
    // Per provider instance. Never reuse server A's metadata on server B.
    observed: Arc<Mutex<Vec<Observation>>>,
}

struct Observation {
    name: String,
    tokens: u32,
    checked: Instant,
}

fn canonical(model: &str) -> &str {
    model.strip_suffix(":latest").unwrap_or(model)
}

fn tokens(value: &Value) -> Option<u32> {
    u32::try_from(value.as_u64()?).ok().filter(|n| *n >= 2)
}

fn model_window(details: &Value) -> Option<u32> {
    if let Some(window) = details.pointer("/details/context_length").and_then(tokens) {
        return Some(window);
    }
    let metadata = details.get("model_info")?.as_object()?;
    if let Some(architecture) = metadata.get("general.architecture").and_then(Value::as_str) {
        return metadata
            .get(&format!("{architecture}.context_length"))
            .and_then(tokens);
    }
    let mut keys = metadata
        .iter()
        .filter(|(k, _)| k.ends_with(".context_length"));
    let (_, value) = keys.next()?;
    if keys.next().is_some() {
        return None;
    }
    tokens(value)
}

impl Limits {
    pub(super) fn from_config(config: &OperatorConfig) -> Self {
        let read = |key| config.env(key).and_then(|v| v.trim().parse::<u32>().ok());
        Self {
            configured: read("OLLAMA_NUM_CTX")
                .filter(|v| (512..=131072).contains(v))
                .unwrap_or(8192),
            output: read("OLLAMA_NUM_PREDICT_OFFLINE")
                .filter(|v| (64..=32768).contains(v))
                .unwrap_or(4096),
            observed: Default::default(),
        }
    }

    pub(super) fn remember_tags(&self, body: &Value) {
        if let Some(models) = body.get("models").and_then(Value::as_array) {
            for model in models {
                if let (Some(name), Some(limit)) = (
                    model.get("name").and_then(Value::as_str),
                    model_window(model),
                ) {
                    self.remember(name, limit);
                }
            }
        }
    }

    fn remember(&self, model: &str, window: u32) {
        if let Ok(mut cache) = self.observed.lock() {
            cache.retain(|entry| {
                entry.name != canonical(model) && entry.checked.elapsed() < Duration::from_secs(300)
            });
            if cache.len() >= 128 {
                cache.remove(0);
            }
            cache.push(Observation {
                name: canonical(model).to_owned(),
                tokens: window,
                checked: Instant::now(),
            });
        }
    }

    fn known(&self, model: &str) -> Option<u32> {
        self.observed
            .lock()
            .ok()?
            .iter()
            .find(|entry| {
                entry.name == canonical(model) && entry.checked.elapsed() < Duration::from_secs(300)
            })
            .map(|entry| entry.tokens)
    }

    pub(super) fn window(&self, model: &str) -> u32 {
        self.configured
            .min(self.known(model).unwrap_or(self.configured))
    }

    // Only the selected model gets a metadata request. No per-model fan-out
    // while drawing the TUI and no request on each follow-up tool call.
    pub(super) fn resolve(&self, base: &str, model: &str) -> u32 {
        if self.known(model).is_none() {
            if let Ok(details) = post_json(
                &format!("{}/api/show", base.trim_end_matches('/')),
                json!({"model":model}),
                None,
                750,
                &[],
            ) {
                if let Some(limit) = model_window(&details) {
                    self.remember(model, limit);
                }
            }
        }
        self.window(model)
    }

    pub(super) fn budget(
        &self,
        model: &str,
        requested: Option<u32>,
        explicit: Option<u32>,
    ) -> (u32, u32) {
        let window = self.window(model).min(explicit.unwrap_or(u32::MAX)).max(2);
        (
            window,
            requested
                .unwrap_or(2048)
                .clamp(1, self.output)
                .min(window / 2),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ambiguous_metadata_cannot_expand_a_window() {
        let mut raw = json!({"model_info":{"a.context_length":10000,"b.context_length":2048}});
        assert_eq!(model_window(&raw), None);
        raw["model_info"]["general.architecture"] = json!("b");
        assert_eq!(model_window(&raw), Some(2048));
        assert_eq!(model_window(&json!({"details":{"context_length":0}})), None);
    }
    #[test]
    fn tagged_limits_only_narrow_and_preserve_explicit_small_requests() {
        let limits = Limits {
            configured: 8192,
            output: 1536,
            observed: Default::default(),
        };
        limits.remember_tags(
            &json!({"models":[{"name":"mini:latest","details":{"context_length":2048}}]}),
        );
        assert_eq!(limits.budget("mini", Some(5000), None), (2048, 1024));
        assert_eq!(limits.budget("mini:other", Some(5000), None), (8192, 1536));
        assert_eq!(limits.budget("mini", Some(8), Some(512)), (512, 8));
    }
}
