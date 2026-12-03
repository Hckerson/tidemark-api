import {
    Controller,
    Get,
    HttpStatus,
    NotFoundException,
    Param,
    Query,
    Res,
    UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
    ApiBearerAuth,
    ApiExcludeEndpoint,
    ApiOperation,
    ApiResponse,
    ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { ConnectionProvider } from 'generated/prisma/enums';
import { ApiEnvelope } from '@common/decorators/api-envelope.decorator';
import { callbackPath, PROVIDER_UNSUPPORTED } from '@common/enums/connections';
import { JwtAuthGuard } from '@common/security';
import { API_PREFIX } from '../../../openapi';
import { ConnectionsService } from './connections.service';
import { ConnectorRegistry } from './connector.registry';
import { SandboxConnector, SandboxDecision } from './connectors';
import { ConsentService } from './consent.service';
import { ConnectionProviderDto } from './dto';

const SANDBOX_PAGE = (links: [string, string][]) =>
    `<!doctype html><html lang="en"><meta charset="utf-8"><title>Sandbox Ads consent</title>
<body><main><h1>Sandbox Ads</h1><p>Tidemark is asking to read your ad accounts and reporting.</p>
<ul>${links.map(([label, href]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ul></main></body></html>`;

const escape = (value: string) =>
    value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

@ApiTags('connections')
@Controller('oauth')
export class OAuthController {
    constructor(
        private readonly consent: ConsentService,
        private readonly registry: ConnectorRegistry,
        private readonly config: ConfigService,
    ) {}

    @Get(':provider/callback')
    @ApiOperation({
        summary:
            'Provider redirect URI; sends the browser back to PG12 with ?authorisation=&outcome=',
    })
    @ApiResponse({ status: 303, description: 'Redirect to the frontend' })
    async callback(
        @Param('provider') provider: string,
        @Res() res: Response,
        @Query('code') code?: string,
        @Query('state') state?: string,
        @Query('error') error?: string,
    ) {
        res.redirect(
            HttpStatus.SEE_OTHER,
            await this.consent.callback(provider, { code, state, error }),
        );
    }

    @Get('sandbox/authorize')
    @ApiExcludeEndpoint()
    sandboxConsent(
        @Res() res: Response,
        @Query('state') state = '',
        @Query('redirect_uri') redirectUri = '',
        @Query('code_challenge') codeChallenge = '',
        @Query('decision') decision?: SandboxDecision,
    ) {
        const sandbox = this.registry.find(ConnectionProvider.SANDBOX);
        const ownCallback = `${this.config.getOrThrow<string>('API_PUBLIC_URL')}/${API_PREFIX}${callbackPath(ConnectionProvider.SANDBOX)}`;
        if (
            !(sandbox instanceof SandboxConnector) ||
            redirectUri !== ownCallback
        ) {
            throw new NotFoundException(PROVIDER_UNSUPPORTED);
        }
        const query = {
            state,
            redirect_uri: redirectUri,
            code_challenge: codeChallenge,
        };
        if (decision && Object.values(SandboxDecision).includes(decision)) {
            res.redirect(
                HttpStatus.SEE_OTHER,
                sandbox.decide(decision, query).toString(),
            );
            return;
        }
        const link = (choice: SandboxDecision) =>
            escape(
                `?${new URLSearchParams({ ...query, decision: choice }).toString()}`,
            );
        res.type('html').send(
            SANDBOX_PAGE([
                ['Allow', link(SandboxDecision.ALLOW)],
                ['Allow without reporting', link(SandboxDecision.PARTIAL)],
                ['Deny', link(SandboxDecision.DENY)],
            ]),
        );
    }
}

@ApiTags('connections')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('connection-providers')
export class ConnectionProvidersController {
    constructor(private readonly connections: ConnectionsService) {}

    @Get()
    @ApiOperation({ summary: 'Providers this deployment can connect (PG12)' })
    @ApiEnvelope(ConnectionProviderDto, { isArray: true })
    list() {
        return this.connections.providers();
    }
}
