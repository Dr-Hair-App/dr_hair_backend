import { BadRequestError, ServiceUnavailableError } from '../../../shared/errors/index.js';
import { config } from '../../../config/env.js';

const escapeHtml = (value) => String(value || '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[character]));

export class EmailService {
  constructor({
    fetchImpl = globalThis.fetch,
    apiKey = () => config.email.apiKey,
    from = () => config.email.from,
    replyTo = () => config.email.replyTo,
  } = {}) {
    this.fetch = fetchImpl;
    this.apiKey = apiKey;
    this.from = from;
    this.replyTo = replyTo;
  }

  async sendOtp({ email, name, otp, purpose, expirySeconds = config.otp.emailExpirySeconds }) {
    if (
      typeof email !== 'string'
      || email.length > 254
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
      || !/^\d{6}$/.test(String(otp || ''))
      || !['password_reset', 'signup_email_verification'].includes(purpose)
      || !Number.isInteger(Number(expirySeconds))
      || Number(expirySeconds) < 60
      || Number(expirySeconds) > 900
    ) {
      throw new BadRequestError('Valid email OTP details are required.');
    }

    const apiKey = this.apiKey();
    if (!apiKey) {
      throw new ServiceUnavailableError('Email OTP delivery is not configured.');
    }

    const greetingName = escapeHtml(String(name || '').trim().split(/\s+/)[0] || 'there');
    const safeOtp = escapeHtml(otp);
    const reset = purpose === 'password_reset';
    const minutes = Math.max(1, Math.ceil(Number(expirySeconds) / 60));
    const subject = reset ? 'Reset Your Password – Dr Hair' : 'Verify Your Email – Dr Hair';
    const heading = reset ? 'Reset your password' : 'Verify your email address';
    const lead = reset
      ? 'We received a request to reset your Dr Hair account password. Use this one-time code to continue:'
      : 'Use this one-time code to verify the email address for your Dr Hair account:';
    const warning = reset
      ? 'If you did not request a password reset, you can ignore this email. Your password will not change.'
      : 'If you did not start creating a Dr Hair account, you can ignore this email.';
    const firstName = String(name || '').trim().split(/\s+/)[0] || 'there';
    const text = `Hello ${firstName},\n\n${lead}\n\n${otp}\n\nThis code expires in ${minutes} minutes and can only be used once. ${warning}\n\nRegards,\nDr Hair Team\nThis is an automated message from a no-reply address.`;
    const html = `<!doctype html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#18212f"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6f8;padding:28px 12px"><tr><td align="center"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;background:#ffffff;border-radius:16px;overflow:hidden"><tr><td style="background:#164f45;padding:24px 28px;color:#ffffff;font-size:22px;font-weight:700">Dr Hair</td></tr><tr><td style="padding:28px"><p style="margin:0 0 18px;font-size:16px">Hello ${greetingName},</p><h1 style="font-size:22px;line-height:1.3;margin:0 0 12px">${heading}</h1><p style="font-size:15px;line-height:1.6;margin:0 0 18px;color:#4b5563">${lead}</p><div style="background:#f0f7f5;border:1px solid #d6e9e3;border-radius:12px;padding:18px;text-align:center;font-size:32px;font-weight:700;letter-spacing:9px;color:#164f45">${safeOtp}</div><p style="font-size:14px;line-height:1.6;margin:18px 0;color:#4b5563">This code expires in <strong>${minutes} minutes</strong> and can only be used once.</p><p style="font-size:13px;line-height:1.6;margin:0;color:#6b7280">${warning}</p><p style="font-size:14px;line-height:1.6;margin:24px 0 0">Regards,<br><strong>Dr Hair Team</strong></p></td></tr><tr><td style="padding:16px 28px;background:#f9fafb;border-top:1px solid #edf0f2;font-size:12px;line-height:1.5;color:#77808c">This is an automated message from a no-reply address. Please do not reply.</td></tr></table></td></tr></table></body></html>`;

    let response;
    try {
      response = await this.fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: this.from(),
          to: [email],
          reply_to: this.replyTo(),
          subject,
          text,
          html,
        }),
        signal: AbortSignal.timeout(8000),
      });
    } catch {
      throw new ServiceUnavailableError('Email OTP could not be delivered. Please try again later.');
    }

    if (!response.ok) {
      // Do not log the provider response: it may contain recipient or request data.
      throw new ServiceUnavailableError('Email OTP could not be delivered. Please try again later.');
    }
    return true;
  }

  async sendPasswordResetOtp({ email, name, otp, expiryMinutes }) {
    return this.sendOtp({
      email,
      name,
      otp,
      purpose: 'password_reset',
      expirySeconds: Number(expiryMinutes) * 60 || config.otp.expirySeconds,
    });
  }
}
