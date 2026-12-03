import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CREDENTIALS_UNAVAILABLE } from '@common/enums/connections';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

export interface Sealed {
    secret: string;
    keyId: string;
}

const parseKey = (base64: string): Buffer => {
    const key = Buffer.from(base64, 'base64');
    if (key.length !== KEY_BYTES) {
        throw new Error(`Credential keys must be ${KEY_BYTES} bytes`);
    }
    return key;
};

const parseRetired = (list = ''): [string, Buffer][] =>
    list
        .split(',')
        .filter(Boolean)
        .map((entry) => {
            const [id, key] = entry.split(':');
            return [id, parseKey(key)];
        });

@Injectable()
export class CredentialVault {
    private readonly current: { id: string; key: Buffer } | null;
    private readonly keys: Map<string, Buffer>;

    constructor(config: ConfigService) {
        const key = config.get<string>('CREDENTIALS_KEY');
        const id = config.getOrThrow<string>('CREDENTIALS_KEY_ID');
        this.current = key ? { id, key: parseKey(key) } : null;
        this.keys = new Map(
            parseRetired(config.get<string>('CREDENTIALS_RETIRED_KEYS')),
        );
        if (this.current) this.keys.set(this.current.id, this.current.key);
    }

    seal(plaintext: string): Sealed {
        if (!this.current) {
            throw new InternalServerErrorException(CREDENTIALS_UNAVAILABLE);
        }
        const iv = randomBytes(IV_BYTES);
        const cipher = createCipheriv(ALGORITHM, this.current.key, iv);
        const data = Buffer.concat([
            cipher.update(plaintext, 'utf8'),
            cipher.final(),
        ]);
        return {
            secret: Buffer.concat([iv, cipher.getAuthTag(), data]).toString(
                'base64',
            ),
            keyId: this.current.id,
        };
    }

    open({ secret, keyId }: Sealed): string {
        const key = this.keys.get(keyId);
        if (!key) throw new Error(`Unknown credential key ${keyId}`);
        const raw = Buffer.from(secret, 'base64');
        const decipher = createDecipheriv(
            ALGORITHM,
            key,
            raw.subarray(0, IV_BYTES),
        );
        decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
        return Buffer.concat([
            decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)),
            decipher.final(),
        ]).toString('utf8');
    }
}
