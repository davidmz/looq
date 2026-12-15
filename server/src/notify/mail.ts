// Mail through SMTP (nodemailer). Messages are plain text with a link.
import nodemailer, { type Transporter } from 'nodemailer';
import type { Ctx } from '../app.ts';
import type { Config } from '../config.ts';
import { logEvent } from '../system-events.ts';

export type Mail = { to: string; subject: string; text: string };
export type Mailer = { sendMail(mail: Mail): Promise<void> };

/** Mail needs the server and the sender; without either everything else works without it. */
export function createMailer(config: Config, transport?: Transporter): Mailer | undefined {
  const t = transport ?? (config.smtpUrl ? nodemailer.createTransport(config.smtpUrl) : undefined);
  const from = config.mailFrom;
  if (!t || !from) return undefined;
  return {
    async sendMail(mail) {
      await t.sendMail({ from, ...mail });
    },
  };
}

/** A letter outside the queue (invite, password reset). A failure is logged, not thrown. */
export async function sendMailQuietly(ctx: Ctx, mail: Mail): Promise<boolean> {
  if (!ctx.mailer) return false;
  try {
    await ctx.mailer.sendMail(mail);
    return true;
  } catch (e) {
    logEvent(ctx, 'mail.failed', null, { to: mail.to, error: (e as Error).message });
    return false;
  }
}
