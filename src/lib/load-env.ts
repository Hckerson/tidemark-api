import { existsSync } from 'node:fs';

const ENV_FILE = '.env';

export const loadLocalEnv = (): void => {
    if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
};
