import { KARTOGRAF_MAX_TOKENS } from './embedding-space.js';

// A source checkout may still have the v3 tokenizer during a rolling upgrade.
interface LegacyTokenizer {
  post_processor: {
    post_process(
      tokens: string[],
      pair: null,
      options: { add_special_tokens: true },
    ): { tokens: string[] };
  } | null;
  tokenize(text: string, options: { add_special_tokens: false }): string[];
  model: { convert_tokens_to_ids(tokens: string[]): number[] };
}

interface Transformers4Tokenizer {
  _tokenizer: {
    encode(
      text: string,
      options: { truncation: true; max_length: number; add_special_tokens: true },
    ): { ids: number[] };
  };
}

function legacyTokenIds(tokenizer: LegacyTokenizer, text: string): number[] {
  const process = (tokens: string[]) =>
    tokenizer.post_processor
      ? tokenizer.post_processor.post_process(tokens, null, { add_special_tokens: true }).tokens
      : tokens;
  const reserved = process([]).length;
  if (reserved >= KARTOGRAF_MAX_TOKENS) throw new Error('Invalid tokenizer special-token budget');
  const content = tokenizer.tokenize(text, { add_special_tokens: false });
  const tokens = process(content.slice(0, KARTOGRAF_MAX_TOKENS - reserved));
  return tokenizer.model.convert_tokens_to_ids(tokens);
}

/** Match Python tokenizers: truncate content BEFORE adding CLS/SEP tokens. */
export function kartografTokenIds(
  tokenizer: LegacyTokenizer | Transformers4Tokenizer,
  text: string,
): number[] {
  // The Transformers wrapper truncates after adding special tokens. The
  // underlying tokenizer reserves space for the entire template first.
  const ids =
    '_tokenizer' in tokenizer
      ? tokenizer._tokenizer.encode(text, {
          add_special_tokens: true,
          truncation: true,
          max_length: KARTOGRAF_MAX_TOKENS,
        }).ids
      : legacyTokenIds(tokenizer, text);
  if (!ids.length || ids.length > KARTOGRAF_MAX_TOKENS || !ids.every(Number.isSafeInteger))
    throw new Error('Invalid tokenizer output');
  return ids;
}
