import { PreTrainedTokenizer } from '@huggingface/transformers';
import { expect, it } from 'vitest';

import {
  KARTOGRAF_MAX_TOKENS,
  KARTOGRAF_TOKENIZER_CONFIG,
} from '../../src/kartograf/embedding-space.js';
import { kartografTokenIds } from '../../src/kartograf/tokenizer.js';

it('preserves both template tokens while truncating long inputs in the offline tokenizer', () => {
  const tokenizer = new PreTrainedTokenizer(
    {
      added_tokens: [],
      normalizer: null,
      decoder: { type: 'WordPiece', prefix: '##', cleanup: false },
      pre_tokenizer: { type: 'WhitespaceSplit' },
      model: {
        type: 'WordPiece',
        unk_token: '[UNK]',
        continuing_subword_prefix: '##',
        max_input_chars_per_word: 100,
        vocab: { '[UNK]': 0, '[CLS]': 1, '[SEP]': 2, żółć: 3, 界: 4 },
      },
      post_processor: { type: 'BertProcessing', cls: ['[CLS]', 1], sep: ['[SEP]', 2] },
    },
    { ...KARTOGRAF_TOKENIZER_CONFIG },
  );
  expect(kartografTokenIds(tokenizer, 'żółć 界')).toEqual([1, 3, 4, 2]);
  expect(kartografTokenIds(tokenizer, 'żółć '.repeat(600))).toEqual([
    1,
    ...Array(KARTOGRAF_MAX_TOKENS - 2).fill(3),
    2,
  ]);
});
