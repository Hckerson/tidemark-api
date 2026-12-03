import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { ConnectionProvider } from 'generated/prisma/enums';
import { PROVIDER_UNSUPPORTED } from '@common/enums/connections';
import { CONNECTORS, type Connector } from './connector.port';

@Injectable()
export class ConnectorRegistry {
    constructor(@Inject(CONNECTORS) private readonly list: Connector[]) {}

    all(): readonly Connector[] {
        return this.list;
    }

    find(provider: string): Connector | undefined {
        return this.list.find(
            (connector) =>
                connector.provider.toLowerCase() === provider.toLowerCase(),
        );
    }

    get(provider: ConnectionProvider): Connector {
        const connector = this.find(provider);
        if (!connector) throw new BadRequestException(PROVIDER_UNSUPPORTED);
        return connector;
    }
}
