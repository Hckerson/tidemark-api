import { randomBytes } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { CredentialVault } from './credential-vault';

const key = () => randomBytes(32).toString('base64');

const vault = (env: Record<string, string | undefined>) =>
    new CredentialVault(
        new ConfigService({ CREDENTIALS_KEY_ID: 'k1', ...env }),
    );

describe('CredentialVault', () => {
    it('round-trips and never stores the plaintext', () => {
        const v = vault({ CREDENTIALS_KEY: key() });
        const sealed = v.seal('{"token":"secret-token"}');
        expect(sealed.keyId).toBe('k1');
        expect(sealed.secret).not.toContain('secret-token');
        expect(v.open(sealed)).toBe('{"token":"secret-token"}');
    });

    it('uses a fresh nonce for every seal', () => {
        const v = vault({ CREDENTIALS_KEY: key() });
        expect(v.seal('same').secret).not.toBe(v.seal('same').secret);
    });

    it('refuses a tampered ciphertext', () => {
        const v = vault({ CREDENTIALS_KEY: key() });
        const sealed = v.seal('payload');
        const raw = Buffer.from(sealed.secret, 'base64');
        raw[raw.length - 1] ^= 1;
        expect(() =>
            v.open({ ...sealed, secret: raw.toString('base64') }),
        ).toThrow();
    });

    it('opens secrets sealed with a retired key after rotation', () => {
        const old = key();
        const sealed = vault({ CREDENTIALS_KEY: old }).seal('payload');
        const rotated = vault({
            CREDENTIALS_KEY: key(),
            CREDENTIALS_KEY_ID: 'k2',
            CREDENTIALS_RETIRED_KEYS: `k1:${old}`,
        });
        expect(rotated.open(sealed)).toBe('payload');
        expect(rotated.seal('new').keyId).toBe('k2');
    });

    it('refuses to seal without a key', () => {
        expect(() => vault({}).seal('payload')).toThrow();
    });
});
