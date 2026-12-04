import { Injectable } from '@nestjs/common';
import { RECOMPUTE_CHUNK } from '@common/enums/attribution';
import { DAY_MS } from '@common/enums/workspace';
import { SaleRepo } from '@common/repos/sale.repo';
import {
    attribute,
    ATTRIBUTION_MODELS,
    startedAndClosed,
    type CountedTouch,
} from './engine';
import { matchTouch } from './matching';

export type AttributionJob =
    | { name: 'attribution.sale'; saleId: string }
    | {
          name: 'attribution.customer';
          workspaceId: string;
          customerKey: string;
          since: string;
      }
    | { name: 'attribution.workspace'; workspaceId: string };

const MAX_LOOKBACK_MS = 90 * DAY_MS;

/** The job handlers. The queue decides when they run; each is safe to repeat. */
@Injectable()
export class AttributionService {
    constructor(private readonly sales: SaleRepo) {}

    async run(job: AttributionJob): Promise<void> {
        switch (job.name) {
            case 'attribution.sale':
                return this.recomputeSale(job.saleId);
            case 'attribution.customer':
                return this.recomputeMany(job.workspaceId, {
                    customerKey: job.customerKey,
                    from: new Date(job.since),
                    to: new Date(Date.parse(job.since) + MAX_LOOKBACK_MS),
                });
            case 'attribution.workspace':
                await this.rematch(job.workspaceId);
                return this.recomputeMany(job.workspaceId, {});
        }
    }

    async recomputeSale(saleId: string): Promise<void> {
        const sale = await this.sales.saleForAttribution(saleId);
        if (!sale) return;
        const from = new Date(
            sale.occurredAt.getTime() - sale.workspace.lookbackDays * DAY_MS,
        );
        const touches: CountedTouch[] = (
            await this.sales.countedTouches(
                sale.workspaceId,
                sale.customerKey,
                from,
                sale.occurredAt,
            )
        ).map((t) => ({
            id: t.id,
            campaignId: t.campaignId as string,
            adId: t.adId,
            occurredAt: t.occurredAt,
        }));
        const net = sale.amountMinor - sale.refundedMinor;
        const rows = ATTRIBUTION_MODELS.flatMap((model) =>
            attribute(net, touches, model).map((credit) => ({
                ...credit,
                model,
            })),
        );
        const { startedByCampaignId, closedByCampaignId } =
            startedAndClosed(touches);
        await this.sales.replaceAttribution(
            sale,
            rows,
            startedByCampaignId,
            closedByCampaignId,
            new Date(),
        );
    }

    async rematch(workspaceId: string): Promise<void> {
        const [touches, campaigns] = await Promise.all([
            this.sales.unmatchedTouches(workspaceId),
            this.sales.campaignIndex(workspaceId),
        ]);
        const matches = touches
            .map((t) => ({ id: t.id, ...matchTouch(t, campaigns) }))
            .filter((m) => m.campaignId);
        if (matches.length) await this.sales.setMatches(workspaceId, matches);
    }

    private async recomputeMany(
        workspaceId: string,
        filter: { customerKey?: string; from?: Date; to?: Date },
    ): Promise<void> {
        let after: string | undefined;
        for (;;) {
            const ids = await this.sales.saleIds(
                workspaceId,
                filter,
                after,
                RECOMPUTE_CHUNK,
            );
            for (const id of ids) await this.recomputeSale(id);
            if (ids.length < RECOMPUTE_CHUNK) return;
            after = ids.at(-1);
        }
    }
}
