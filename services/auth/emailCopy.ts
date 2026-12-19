// Subject, plain text and simple HTML for the two account emails. Product name: Peak.
import type { EmailMessage } from '../external';

type Copy = Omit<EmailMessage, 'to'>;

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function render(subject: string, intro: string, action: string, url: string, outro: string): Copy {
  const text = `${intro}\n\n${action}: ${url}\n\n${outro}\n\nPeak`;
  const html =
    `<div style="font-family:sans-serif;font-size:16px;line-height:1.5;color:#1a1a1a">` +
    `<p>${escapeHtml(intro)}</p>` +
    `<p><a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 18px;background:#1f6b4a;color:#fff;border-radius:6px;text-decoration:none">${escapeHtml(action)}</a></p>` +
    `<p style="color:#555">${escapeHtml(outro)}</p><p>Peak</p></div>`;
  return { subject, text, html };
}

export function verificationEmail(url: string): Copy {
  return render(
    'Confirm your email for Peak',
    'Welcome to Peak. Confirm your email address to finish creating your account.',
    'Confirm email',
    url,
    'This link works for 24 hours and can be used once. If you did not sign up, you can ignore this email.',
  );
}

export function passwordResetEmail(url: string): Copy {
  return render(
    'Reset your Peak password',
    'Someone asked to reset the password for your Peak account. If that was you, choose a new one.',
    'Reset password',
    url,
    'This link works for 1 hour and can be used once. Resetting signs you out on every device. If you did not ask for this, you can ignore this email.',
  );
}
