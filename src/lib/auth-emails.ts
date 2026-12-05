import { DIGEST_FROM } from './config';

/**
 * Transactional auth emails (confirm signup, reset password), sent via Resend.
 * Wording and layout carried over from the former Supabase templates.
 */

type EmailCopy = { heading: string; body: string; button: string; footer: string };

const COPY = {
  confirm: {
    subject: 'Confirm your email',
    heading: 'Confirm your email',
    body: 'Confirm your email address to activate your account.',
    button: 'Confirm email',
    footer: "If you didn't create an account, you can safely ignore this email.",
  },
  reset: {
    subject: 'Reset your password',
    heading: 'Reset your password',
    body: 'We received a request to reset your password. Follow the link below to choose a new one.',
    button: 'Reset password',
    footer: "If you didn't request this, you can safely ignore this email.",
  },
} as const;

function escapeAttr(s: string) {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function renderAuthEmail(copy: EmailCopy, url: string): string {
  const href = escapeAttr(url);
  const font = 'font-family: Arial, Helvetica, sans-serif;';
  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="x-apple-disable-message-reformatting" />
  </head>
  <body style="margin: 0; padding: 0; background-color: #f4f4f4;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #f4f4f4;">
      <tr>
        <td align="center" style="padding: 32px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width: 480px; background-color: #ffffff; border-radius: 16px; border: 1px solid #ececec;">
            <tr>
              <td align="center" style="padding: 40px 40px 0 40px;">
                <img src="https://track.balanceofnature.com/bon-logo.png" alt="Balance of Nature" width="220" style="display: block; width: 220px; max-width: 60%; height: auto;" />
              </td>
            </tr>
            <tr>
              <td align="center" style="padding: 10px 40px 0 40px;">
                <p style="margin: 0; ${font} font-size: 12px; line-height: 1.4; color: #6b7280;">30-Day Whole Health System&trade; Supplement Journey Tracker</p>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding: 28px 40px 0 40px;">
                <h1 style="margin: 0; ${font} font-size: 22px; line-height: 1.3; font-weight: bold; color: #1a1a1a;">${copy.heading}</h1>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding: 12px 40px 0 40px;">
                <p style="margin: 0; ${font} font-size: 15px; line-height: 1.5; color: #555555;">${copy.body}</p>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding: 28px 40px 0 40px;">
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-radius: 999px; background-color: #8dc640;">
                      <a href="${href}" style="display: inline-block; padding: 14px 32px; ${font} font-size: 15px; font-weight: bold; color: #0a2112; text-decoration: none; border-radius: 999px;">${copy.button}</a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding: 28px 40px 40px 40px;">
                <p style="margin: 0; ${font} font-size: 12px; line-height: 1.5; color: #999999;">${copy.footer}</p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}

/** Send a confirm/reset email. Throws on failure so Better Auth surfaces it. */
export async function sendAuthEmail(kind: keyof typeof COPY, to: string, url: string) {
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error('RESEND_API_KEY is not set');
  const copy = COPY[kind];
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from: DIGEST_FROM,
      to: [to],
      subject: copy.subject,
      html: renderAuthEmail(copy, url),
      text: `${copy.body}\n\n${copy.button}: ${url}\n\n${copy.footer}`,
    }),
  });
  if (!res.ok) {
    throw new Error(`Resend send failed (${res.status}): ${await res.text()}`);
  }
}
