'use client';

import { useEffect, useState } from 'react';
import { Loader2, Lock, X } from 'lucide-react';
import EmailSignaturePreview from '@/app/components/email/EmailSignaturePreview';
import { WORK_DOMAIN, checkWorkEmail } from '@/lib/ops/mail/addresses';
import { mailApi, type MailIdentity } from './mail-client';

const FIELD =
  'w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-600 focus:border-gray-500 focus:outline-none';

/** Your name and work email. The signature is shown but can't be edited: it is the same for everyone. */
export default function MailSettings({
  identity,
  loginEmail,
  onClose,
  onSaved,
}: {
  identity: MailIdentity;
  loginEmail: string | null;
  onClose: () => void;
  onSaved: (identity: MailIdentity) => void;
}) {
  const [name, setName] = useState(identity.displayName);
  const [local, setLocal] = useState(identity.workEmail?.split('@')[0] ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const checked = local.trim() ? checkWorkEmail(local) : null;
  const email = checked && 'email' in checked ? checked.email : `${local.trim() || 'you'}@${WORK_DOMAIN}`;
  const changingEmail = Boolean(identity.workEmail) && email !== identity.workEmail;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!checked || 'error' in checked) {
      setError(checked && 'error' in checked ? checked.error : 'Enter your work email.');
      return;
    }
    setSaving(true);
    setError(null);
    const res = await mailApi<{ identity: MailIdentity }>('settings', {
      method: 'PATCH',
      body: { displayName: name, workEmail: email },
    });
    setSaving(false);
    if (res.error !== null) setError(res.error);
    else onSaved(res.data.identity);
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-start justify-center overflow-y-auto bg-black/70 p-4" onMouseDown={onClose}>
      <form
        onSubmit={save}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Email settings"
        className="my-8 w-full max-w-lg rounded-xl border border-gray-800 bg-gray-900 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-gray-800 px-5 py-3">
          <h2 className="text-sm font-bold text-white">Email settings</h2>
          <button type="button" onClick={onClose} className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5">
          <div>
            <label htmlFor="mail-name" className="mb-1 block text-xs font-semibold text-gray-300">Your name</label>
            <input id="mail-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus className={FIELD} />
            <p className="mt-1 text-[11px] text-gray-500">People see this when you write to them.</p>
          </div>

          <div>
            <label htmlFor="mail-address" className="mb-1 block text-xs font-semibold text-gray-300">Work email</label>
            <div className="flex">
              <input
                id="mail-address"
                value={local}
                onChange={(e) => setLocal(e.target.value.split('@')[0].toLowerCase())}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="firstname"
                className={`${FIELD} rounded-r-none`}
              />
              <span className="flex items-center rounded-r-md border border-l-0 border-gray-700 bg-gray-800 px-3 text-sm text-gray-400">@{WORK_DOMAIN}</span>
            </div>
            <p className="mt-1 text-[11px] text-gray-500">
              You send and receive only from this address.
              {loginEmail ? ` New mail alerts go to ${loginEmail}, the email you sign in with.` : ''}
            </p>
            {changingEmail && (
              <p className="mt-2 rounded-md bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
                Mail sent to {identity.workEmail} after this will go to the team inbox.
              </p>
            )}
          </div>

          <div>
            <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-gray-300">
              <Lock className="h-3 w-3 text-gray-500" /> Signature
            </p>
            <EmailSignaturePreview senderName={name || 'Your name'} fromEmail={email} />
            <p className="mt-1 text-[11px] text-gray-500">Added to every email. The layout is the same for everyone at Keystone.</p>
          </div>

          {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
        </div>

        <div className="flex justify-end gap-2 border-t border-gray-800 px-5 py-3">
          <button type="button" onClick={onClose} className="rounded-lg px-3 py-1.5 text-xs font-semibold text-gray-400 hover:text-white">Cancel</button>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />} Save
          </button>
        </div>
      </form>
    </div>
  );
}
