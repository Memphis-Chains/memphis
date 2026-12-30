import {
  createCipheriv,
  createHash,
  generateKeyPairSync,
  randomBytes,
  scryptSync,
} from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { hashWithSalt } from '../../src/infra/auth/operator-gate.js';

const createdAt = '2026-12-01T10:00:00.000Z';
const passphrase = 'synthetic-recovery-operator-passphrase';
const salt = randomBytes(16).toString('hex');
const operator = {
  schemaVersion: 1,
  passphraseHash: hashWithSalt(passphrase, salt),
  salt,
  createdAt,
  updatedAt: createdAt,
  recoveryQuestionHint: 'Synthetic question',
  recoveryHash: hashWithSalt('synthetic-recovery-answer', salt),
};

function seal(master: Buffer, bytes: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', master, iv);
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return {
    encrypted: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

/** Build a synthetic v2 vault independently of the recovery implementation. */
export function writeCredentialPackageFixture(dataDir: string) {
  const root = resolve(dataDir);
  const pepper = 'synthetic-recovery-vault-pepper';
  const key = 'fixture_api_key';
  const plaintext = 'synthetic-recovery-credential-plaintext';
  const pair = generateKeyPairSync('ed25519');
  const publicKeyHex = pair.publicKey
    .export({ type: 'spki', format: 'der' })
    .subarray(-32)
    .toString('hex');
  const seedHex = pair.privateKey
    .export({ type: 'pkcs8', format: 'der' })
    .subarray(-32)
    .toString('hex');
  const did = `did:key:ed25519:${publicKeyHex}`;
  const master = randomBytes(32);
  const kek = scryptSync(pepper, 'memphis-vault-state-v2', 32);
  const { encrypted, iv, tag } = seal(kek, master);
  const state = {
    version: 2,
    salt: randomBytes(32).toString('base64'),
    encryptedMasterKey: encrypted,
    iv,
    tag,
  };
  const entries = [
    { key, value: plaintext },
    { key: 'did_seed', value: seedHex },
  ].map(({ key, value }) => {
    const sealed = seal(master, Buffer.from(value));
    const payload = JSON.stringify({ key, encrypted: sealed.encrypted, iv: sealed.iv });
    const fingerprint = createHash('sha256').update(payload).digest('hex');
    return { key, ...sealed, createdAt, fingerprint };
  });
  kek.fill(0);
  master.fill(0);

  mkdirSync(join(root, 'config'), { recursive: true, mode: 0o700 });
  const write = (name: string, value: unknown) =>
    writeFileSync(join(root, name), JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  write('vault-state.json', state);
  write('vault-entries.json', entries);
  write('did.json', { schemaVersion: 1, algorithm: 'ed25519', did, publicKeyHex, createdAt });
  write('config/operator.json', operator);
  const rawEnv: NodeJS.ProcessEnv = {
    MEMPHIS_HOME: root,
    MEMPHIS_DATA_DIR: root,
    MEMPHIS_VAULT_STATE_PATH: join(root, 'vault-state.json'),
    MEMPHIS_VAULT_ENTRIES_PATH: join(root, 'vault-entries.json'),
    MEMPHIS_OPERATOR_PASSPHRASE: passphrase,
    MEMPHIS_VAULT_PEPPER: pepper,
    RUST_CHAIN_BRIDGE_PATH: process.env.RUST_CHAIN_BRIDGE_PATH,
    RUST_CHAIN_ENABLED: 'true',
  };
  return { rawEnv, pepper, passphrase, key, plaintext, did, publicKeyHex, seedHex };
}
