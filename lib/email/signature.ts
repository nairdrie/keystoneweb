/** Derive a display name from an email address, e.g. "nick.smith@gmail.com" → "Nick Smith" */
export function nameFromEmail(email: string): string {
  const username = email.split('@')[0];
  return username
    .split(/[._-]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

// The www address: the bare domain redirects, and some email clients don't follow that for images.
const LOGO_URL = 'https://www.keystoneweb.ca/assets/logo/keystone-logo.png';
const SITE_URL = 'https://keystoneweb.ca';
const COMPANY = 'Keystone Web Design';

/**
 * The one signature for mail sent from the ops panel. Only the name and address
 * change from person to person. The panel's previews render this same HTML.
 *
 * Tables with width/height attributes, because Outlook ignores most CSS sizes.
 */
export function buildSignatureHtml({
  senderName,
  fromEmail,
}: {
  senderName: string;
  fromEmail: string;
}): string {
  const email = escapeHtml(fromEmail);
  return `<table class="keystone_signature" cellpadding="0" cellspacing="0" border="0" role="presentation" style="margin-top:24px;border-collapse:collapse;font-family:Arial,Helvetica,sans-serif">
<tr>
<td valign="middle" style="padding:4px 16px 4px 0;border-right:2px solid #2563eb;vertical-align:middle"><a href="${SITE_URL}" target="_blank" style="text-decoration:none"><img src="${LOGO_URL}" alt="${COMPANY}" width="160" height="40" border="0" style="display:block;width:160px;height:40px;max-width:none"></a></td>
<td valign="middle" style="padding:4px 0 4px 16px;vertical-align:middle">
<div style="font-size:15px;line-height:20px;font-weight:bold;color:#111827">${escapeHtml(senderName)}</div>
<div style="font-size:13px;line-height:18px;color:#6b7280">${COMPANY}</div>
<div style="font-size:12px;line-height:18px"><a href="mailto:${email}" style="color:#6b7280;text-decoration:none">${email}</a> &nbsp;|&nbsp; <a href="${SITE_URL}" target="_blank" style="color:#2563eb;text-decoration:none">keystoneweb.ca</a></div>
</td>
</tr>
</table>`;
}

/** The same signature for plain-text readers. "-- " (with the space) is the marker clients look for. */
export function buildSignatureText({
  senderName,
  fromEmail,
}: {
  senderName: string;
  fromEmail: string;
}): string {
  return `-- \n${senderName}\n${COMPANY}\n${fromEmail}\n${SITE_URL}`;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
