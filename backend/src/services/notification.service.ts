import { DateTime } from 'luxon';
import nodemailer, { type Transporter } from 'nodemailer';
import type { AppEnv } from '../config/env.js';
import type { AppLogger } from '../config/logger.js';

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface EmailSendResult {
  messageId: string;
  previewUrl?: string;
}

export interface EmailTransport {
  sendMail(message: EmailMessage): Promise<EmailSendResult>;
  close?: () => Promise<void>;
}

export function createInMemoryEmailTransport(options?: {
  onSend?: (message: EmailMessage) => Promise<void> | void;
}): EmailTransport & { sent: EmailMessage[]; clear: () => void } {
  const sent: EmailMessage[] = [];
  let seq = 0;

  return {
    sent,
    clear() {
      sent.length = 0;
    },
    async sendMail(message) {
      if (options?.onSend) {
        await options.onSend(message);
      }
      sent.push(message);
      seq += 1;
      return { messageId: `in-memory-${seq}` };
    },
  };
}

export function createNodemailerTransport(env: AppEnv, logger: AppLogger): EmailTransport {
  let transporterPromise: Promise<{ transporter: Transporter; isEthereal: boolean }> | null = null;

  async function getTransporter(): Promise<{ transporter: Transporter; isEthereal: boolean }> {
    if (transporterPromise) {
      return transporterPromise;
    }

    transporterPromise = (async () => {
      if (env.SMTP_USER.length > 0 && env.SMTP_PASS.length > 0) {
        const transporter = nodemailer.createTransport({
          host: env.SMTP_HOST,
          port: env.SMTP_PORT,
          secure: env.SMTP_PORT === 465,
          auth: {
            user: env.SMTP_USER,
            pass: env.SMTP_PASS,
          },
        });
        return { transporter, isEthereal: env.SMTP_HOST.includes('ethereal') };
      }

      if (env.NODE_ENV === 'development') {
        const account = await nodemailer.createTestAccount();
        const transporter = nodemailer.createTransport({
          host: account.smtp.host,
          port: account.smtp.port,
          secure: account.smtp.secure,
          auth: {
            user: account.user,
            pass: account.pass,
          },
        });
        logger.info(
          { host: account.smtp.host, user: account.user },
          'Created Ethereal dev email account for appointment reminders',
        );
        return { transporter, isEthereal: true };
      }

      throw new Error('SMTP credentials are not configured.');
    })();

    return transporterPromise;
  }

  return {
    async sendMail(message) {
      const { transporter, isEthereal } = await getTransporter();
      const info = await transporter.sendMail({
        from: env.EMAIL_FROM,
        to: message.to,
        subject: message.subject,
        text: message.text,
      });
      const preview = isEthereal ? nodemailer.getTestMessageUrl(info) : false;
      const previewUrl = typeof preview === 'string' ? preview : undefined;
      if (previewUrl) {
        logger.info({ previewUrl, to: message.to }, 'Ethereal email preview available');
      }
      return {
        messageId: info.messageId,
        ...(previewUrl !== undefined ? { previewUrl } : {}),
      };
    },

    async close() {
      if (!transporterPromise) {
        return;
      }
      try {
        const { transporter } = await transporterPromise;
        transporter.close();
      } catch {
        // Ignore initialization errors during shutdown.
      }
    },
  };
}

export interface BookingReminderInput {
  to: string;
  patientName: string;
  doctorName: string;
  doctorTimezone: string;
  startTime: Date;
  kind: 't24h' | 't1h';
}

export function createNotificationService(deps: { transport: EmailTransport; logger: AppLogger }) {
  async function sendBookingReminder(input: BookingReminderInput): Promise<EmailSendResult> {
    const label = input.kind === 't24h' ? '24 hours' : '1 hour';
    const localFormatted = DateTime.fromJSDate(input.startTime, {
      zone: input.doctorTimezone,
    }).toFormat('ccc, dd LLL yyyy HH:mm ZZZZ');

    const result = await deps.transport.sendMail({
      to: input.to,
      subject: `Reminder: appointment with ${input.doctorName} in ${label}`,
      text: [
        `Hello ${input.patientName},`,
        '',
        `This is a reminder that your appointment with ${input.doctorName} is coming up in ${label}.`,
        `Scheduled time: ${localFormatted} (${input.startTime.toISOString()} UTC).`,
        '',
        '— PulseBook',
      ].join('\n'),
    });

    deps.logger.info(
      {
        to: input.to,
        kind: input.kind,
        messageId: result.messageId,
        ...(result.previewUrl !== undefined ? { previewUrl: result.previewUrl } : {}),
      },
      'Booking reminder sent',
    );
    return result;
  }

  return { sendBookingReminder };
}

export type NotificationService = ReturnType<typeof createNotificationService>;
