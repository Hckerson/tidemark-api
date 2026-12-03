import type { MailMessage } from '@common/mail';

export const resetMail = (to: string, link: string): MailMessage => ({
    to,
    subject: 'Reset your Tidemark password',
    text: [
        'Use this link to set a new password. It expires in 1 hour and works once.',
        link,
        'Setting a new password signs you out everywhere else. If you did not ask for this, ignore this email; your password stays the same.',
    ].join('\n\n'),
});

export const verifyMail = (to: string, link: string): MailMessage => ({
    to,
    subject: 'Confirm your email for Tidemark',
    text: [
        'Use this link to confirm your email address. It expires in 24 hours.',
        link,
        'If you did not create a Tidemark account, ignore this email.',
    ].join('\n\n'),
});
