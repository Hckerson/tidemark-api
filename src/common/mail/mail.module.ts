import { Global, Module } from '@nestjs/common';
import { DevMailer } from './dev-mailer';
import { MAILER } from './mailer.port';

@Global()
@Module({
    providers: [{ provide: MAILER, useClass: DevMailer }],
    exports: [MAILER],
})
export class MailModule {}
