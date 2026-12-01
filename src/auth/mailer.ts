import { Logger, ServiceUnavailableException } from '@nestjs/common';
import * as nodemailer from 'nodemailer';

/**
 * Minimal SMTP mailer used for password-reset codes.
 *
 * Configure with environment variables (Gmail example):
 *   SMTP_HOST=smtp.gmail.com
 *   SMTP_PORT=465
 *   SMTP_USER=your-account@gmail.com
 *   SMTP_PASS=<16-character Google App Password>
 *   MAIL_FROM="EN TEC <your-account@gmail.com>"   (optional, defaults to SMTP_USER)
 */
const logger = new Logger('Mailer');
let transporter: nodemailer.Transporter | null = null;

export function isMailerConfigured(): boolean {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function getTransporter(): nodemailer.Transporter {
  if (!isMailerConfigured()) {
    throw new ServiceUnavailableException('خدمة البريد غير مفعّلة حالياً، تواصل مع مسؤول النظام');
  }
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT || 465);
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465,
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transporter;
}

export async function sendResetCodeEmail(to: string, code: string, minutes: number): Promise<void> {
  const from = process.env.MAIL_FROM || process.env.SMTP_USER!;
  const html = `
  <div dir="rtl" style="font-family:Tahoma,Arial,sans-serif;background:#050a12;padding:32px;color:#e2e8f0">
    <div style="max-width:440px;margin:auto;background:#0d1520;border:1px solid #1f2b38;border-radius:16px;padding:28px;text-align:center">
      <div style="font-size:22px;font-weight:900;color:#fff"><span style="color:#00CC99">EN</span> TEC</div>
      <p style="color:#94a3b8;margin:18px 0 6px">رمز إعادة تعيين كلمة المرور الخاص بك:</p>
      <div style="font-size:34px;letter-spacing:10px;font-weight:900;color:#00CC99;margin:10px 0 18px" dir="ltr">${code}</div>
      <p style="color:#94a3b8;font-size:13px">الرمز صالح لمدة ${minutes} دقائق. إذا لم تطلب هذا الرمز تجاهل هذه الرسالة.</p>
    </div>
  </div>`;

  try {
    await getTransporter().sendMail({
      from,
      to,
      subject: 'رمز إعادة تعيين كلمة المرور — EN TEC',
      text: `رمز إعادة تعيين كلمة المرور: ${code}\nصالح لمدة ${minutes} دقائق.`,
      html,
    });
  } catch (error) {
    if (error instanceof ServiceUnavailableException) throw error;
    logger.error(`Failed to send reset code: ${(error as Error).message}`);
    throw new ServiceUnavailableException('تعذر إرسال البريد حالياً، حاول لاحقاً');
  }
}
