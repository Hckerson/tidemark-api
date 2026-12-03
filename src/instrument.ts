import { loadLocalEnv } from '@lib/load-env';
import { startTracing } from '@common/observability/tracing';

loadLocalEnv();

export const stopTracing = startTracing();
