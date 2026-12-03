import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NodeEnv } from '@common/enums/env';
import type { Mailer, MailMessage } from './mailer.port';

@Injectable()
export class DevMailer implements Mailer {
    private readonly logger = new Logger(DevMailer.name);

    constructor(private readonly config: ConfigService) {}

    send({ to, subject, text }: MailMessage): Promise<void> {
        if (this.config.get<string>('NODE_ENV') === NodeEnv.PRODUCTION) {
            this.logger.warn(`No mail provider: dropped "${subject}"`);
        } else {
            this.logger.log(`To ${to}: ${subject}\n${text}`);
        }
        return Promise.resolve();
    }
}
