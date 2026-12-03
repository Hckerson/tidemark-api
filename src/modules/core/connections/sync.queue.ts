import { Injectable, Logger } from '@nestjs/common';
import { SyncExecutor } from './sync.executor';

export const SYNC_QUEUE = Symbol('SYNC_QUEUE');

export interface SyncQueue {
    enqueue(runIds: readonly string[]): void;
}

/**
 * Interim and not durable: runs each queued SyncRun in this process.
 * Replaced by the job runner chosen through stackcraft (connections-and-spend.md decision 6).
 */
@Injectable()
export class InProcessSyncQueue implements SyncQueue {
    private readonly logger = new Logger(InProcessSyncQueue.name);
    private readonly pending = new Set<Promise<void>>();

    constructor(private readonly executor: SyncExecutor) {}

    enqueue(runIds: readonly string[]): void {
        for (const id of runIds) {
            const job = new Promise<void>((resolve) => setImmediate(resolve))
                .then(() => this.executor.run(id))
                .catch((error: unknown) =>
                    this.logger.error(`Sync run ${id} crashed`, error),
                )
                .finally(() => this.pending.delete(job));
            this.pending.add(job);
        }
    }

    /** Resolves once every queued run has finished (tests and shutdown). */
    async drain(): Promise<void> {
        while (this.pending.size) await Promise.all([...this.pending]);
    }
}
