'use client';

import { useState, useRef, useEffect } from 'react';
import { UserCircle, Ban, Unlock, CreditCard, ChevronDown, Mail, Puzzle, Wrench, FolderUp } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { createPortal } from 'react-dom';
import MailComposerDialog from '@/app/ops/email/MailComposerDialog';

interface UserActionsProps {
  userId: string;
  userEmail: string;
  isBanned: boolean;
  currentPlan: string;
  phone: string | null;
  staticHosting: boolean;
}

interface UserSiteRow {
  id: string;
  site_slug: string | null;
  business_type: string | null;
  is_published: boolean;
  published_domain: string | null;
  custom_domain: string | null;
}

export default function UserActions({ userId, userEmail, isBanned, currentPlan, phone, staticHosting }: UserActionsProps) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [showPlanMenu, setShowShowPlanMenu] = useState(false);
  const [showContact, setShowContact] = useState(false);
  const [showEmail, setShowEmail] = useState(false);
  const [menuCoords, setMenuCoords] = useState({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLDivElement>(null);

  const [copied, setCopied] = useState<string | null>(null);

  // Manage-site picker state
  const [showManagePicker, setShowManagePicker] = useState(false);
  const [managePickerCoords, setManagePickerCoords] = useState({ top: 0, left: 0 });
  const [userSites, setUserSites] = useState<UserSiteRow[] | null>(null);
  const [loadingSites, setLoadingSites] = useState(false);
  const manageTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (showPlanMenu && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setMenuCoords({
        top: rect.bottom + window.scrollY,
        left: rect.right - 128 + window.scrollX,
      });
    }
  }, [showPlanMenu]);

  async function handleImpersonate() {
    if (!confirm(`Are you sure you want to login as ${userEmail}?`)) return;
    setLoading(true);
    try {
      const res = await fetch('/api/ops/impersonate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId }),
      });
      if (res.ok) window.location.href = 'https://keystoneweb.ca';
      else alert('Failed to impersonate');
    } finally {
      setLoading(false);
    }
  }

  async function openManagePicker() {
    if (manageTriggerRef.current) {
      const rect = manageTriggerRef.current.getBoundingClientRect();
      setManagePickerCoords({
        top: rect.bottom + window.scrollY + 4,
        left: rect.right - 280 + window.scrollX,
      });
    }
    setShowManagePicker(true);

    if (userSites !== null) return;
    setLoadingSites(true);
    try {
      const res = await fetch(`/api/ops/users/${userId}/sites`);
      if (res.ok) {
        const d = await res.json();
        setUserSites(d.sites || []);
      } else {
        setUserSites([]);
      }
    } catch {
      setUserSites([]);
    } finally {
      setLoadingSites(false);
    }
  }

  async function startManagingSite(siteId: string) {
    try {
      const res = await fetch('/api/ops/manage-site', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId }),
      });
      if (res.ok) {
        window.location.href = `https://keystoneweb.ca/admin?siteId=${encodeURIComponent(siteId)}`;
      } else {
        const err = await res.json().catch(() => ({}));
        alert(`Failed to enter manage mode: ${err?.error || res.status}`);
      }
    } catch (e) {
      alert(`Failed to enter manage mode: ${(e as Error).message}`);
    }
  }

  async function toggleBan() {
    const action = isBanned ? 'unban' : 'ban';
    if (!confirm(`Are you sure you want to ${action} ${userEmail}?`)) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/ops/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_banned: !isBanned }),
      });
      if (res.ok) router.refresh();
      else alert(`Failed to ${action}`);
    } finally {
      setLoading(false);
    }
  }

  async function toggleStaticHosting() {
    const question = staticHosting
      ? `Turn off static hosting for ${userEmail}? Their static sites go offline at once.`
      : `Turn on static hosting for ${userEmail}? They can then host any files on *.kswd.ca, and Keystone can't check encrypted ones.`;
    if (!confirm(question)) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/ops/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ static_hosting: !staticHosting }),
      });
      if (res.ok) router.refresh();
      else alert('Failed to update static hosting');
    } finally {
      setLoading(false);
    }
  }

  async function changePlan(newPlan: string) {
    if (!confirm(`Change ${userEmail} to ${newPlan} plan?`)) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/ops/users/${userId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ plan: newPlan }),
      });
      if (res.ok) {
        setShowShowPlanMenu(false);
        router.refresh();
      } else alert('Failed to update plan');
    } finally {
      setLoading(false);
    }
  }

  async function copyToClipboard(text: string, label: string) {
    await navigator.clipboard.writeText(text);
    setCopied(label);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <>
      <div className="flex items-center justify-end gap-2">
        {/* Manage Add-Ons */}
        <button
          onClick={() => router.push(`/users/${userId}/addons`)}
          className="p-1.5 rounded-md bg-gray-800 text-gray-400 hover:text-white hover:bg-gray-700 transition-colors"
          title="Manage Add-Ons"
        >
          <Puzzle className="w-4 h-4" />
        </button>

        {/* Static hosting */}
        <button
          onClick={toggleStaticHosting}
          disabled={loading}
          className={`p-1.5 rounded-md transition-colors disabled:opacity-50 ${
            staticHosting ? 'bg-emerald-900/30 text-emerald-400 hover:bg-emerald-900/50' : 'bg-gray-800 text-gray-400 hover:text-white hover:bg-gray-700'
          }`}
          title={staticHosting ? 'Static hosting is on. Turn off' : 'Turn on static hosting'}
        >
          <FolderUp className="w-4 h-4" />
        </button>

        {/* Contact */}
        <button
          onClick={() => setShowContact(true)}
          className="p-1.5 rounded-md bg-gray-800 text-gray-400 hover:text-white hover:bg-gray-700 transition-colors"
          title="Contact User"
        >
          <Mail className="w-4 h-4" />
        </button>

        {/* Manage Site (admin) — opens admin shell as the admin, no impersonation */}
        <button
          ref={manageTriggerRef}
          onClick={openManagePicker}
          disabled={loading}
          className="p-1.5 rounded-md bg-indigo-600 text-white hover:bg-indigo-500 transition-colors disabled:opacity-50"
          title="Manage Site"
        >
          <Wrench className="w-4 h-4" />
        </button>

        {/* Impersonate */}
        <button
          onClick={handleImpersonate}
          disabled={loading}
          className="p-1.5 rounded-md bg-amber-600 text-white hover:bg-amber-500 transition-colors disabled:opacity-50"
          title="Login As"
        >
          <UserCircle className="w-4 h-4" />
        </button>

        {/* Ban/Unban */}
        <button
          onClick={toggleBan}
          disabled={loading}
          className={`p-1.5 rounded-md transition-colors ${
            isBanned
              ? 'bg-emerald-900/30 text-emerald-400 hover:bg-emerald-900/50'
              : 'bg-red-900/30 text-red-400 hover:bg-red-900/50'
          }`}
          title={isBanned ? 'Unban User' : 'Ban User'}
        >
          {isBanned ? <Unlock className="w-4 h-4" /> : <Ban className="w-4 h-4" />}
        </button>

        {/* Plan Dropdown */}
        <div className="relative" ref={triggerRef}>
          <button
            onClick={() => setShowShowPlanMenu(!showPlanMenu)}
            disabled={loading}
            className="p-1.5 rounded-md bg-gray-800 text-gray-400 hover:text-white hover:bg-gray-700 transition-colors flex items-center gap-1"
            title="Change Plan"
          >
            <CreditCard className="w-4 h-4" />
            <ChevronDown className="w-3 h-3" />
          </button>

          {showPlanMenu && createPortal(
            <>
              <div
                className="fixed inset-0 z-[60]"
                onClick={() => setShowShowPlanMenu(false)}
              />
              <div
                className="absolute z-[70] mt-2 w-32 rounded-md bg-gray-800 border border-gray-700 shadow-xl overflow-hidden"
                style={{
                  top: menuCoords.top,
                  left: menuCoords.left
                }}
              >
                {['Free', 'Basic', 'Pro'].map((p) => (
                  <button
                    key={p}
                    onClick={() => changePlan(p)}
                    className={`w-full text-left px-3 py-2 text-xs hover:bg-gray-700 transition-colors ${
                      currentPlan.toLowerCase().includes(p.toLowerCase()) ? 'text-emerald-400 font-bold' : 'text-gray-300'
                    }`}
                  >
                    {p}
                  </button>
                ))}
              </div>
            </>,
            document.body
          )}
        </div>
      </div>

      {/* Manage Site Picker */}
      {showManagePicker && createPortal(
        <>
          <div
            className="fixed inset-0 z-[60]"
            onClick={() => setShowManagePicker(false)}
          />
          <div
            className="absolute z-[70] w-[280px] rounded-md bg-gray-800 border border-gray-700 shadow-xl overflow-hidden"
            style={{ top: managePickerCoords.top, left: managePickerCoords.left }}
          >
            <div className="px-3 py-2 border-b border-gray-700 text-xs text-gray-400 uppercase tracking-wider font-semibold flex items-center gap-2">
              <Wrench className="w-3 h-3" />
              Manage site for {userEmail.split('@')[0]}
            </div>
            <div className="max-h-72 overflow-y-auto">
              {loadingSites && (
                <div className="px-3 py-4 text-xs text-gray-500 text-center">Loading sites…</div>
              )}
              {!loadingSites && userSites !== null && userSites.length === 0 && (
                <div className="px-3 py-4 text-xs text-gray-500 text-center">This user has no sites.</div>
              )}
              {!loadingSites && userSites && userSites.map((s) => (
                <button
                  key={s.id}
                  onClick={() => startManagingSite(s.id)}
                  className="w-full text-left px-3 py-2 hover:bg-gray-700 transition-colors flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-white truncate">{s.site_slug || '(untitled)'}</div>
                    <div className="text-[11px] text-gray-500 truncate">
                      {s.custom_domain || (s.published_domain ? `${s.published_domain}.kswd.ca` : 'draft')}
                    </div>
                  </div>
                  {s.is_published && (
                    <span className="shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-900/40 text-emerald-400">LIVE</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        </>,
        document.body
      )}

      {/* Contact Modal */}
      {showContact && createPortal(
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/60">
          <div className="w-full max-w-md rounded-lg border border-gray-700 bg-gray-900 shadow-2xl">
            <div className="flex items-center justify-between border-b border-gray-800 px-5 py-4">
              <h3 className="text-sm font-semibold text-white">Contact User</h3>
              <button
                onClick={() => setShowContact(false)}
                className="text-gray-500 hover:text-white text-lg leading-none"
              >
                &times;
              </button>
            </div>

            <div className="px-5 py-4 space-y-4">
              {/* Quick copy info */}
              <div className="space-y-2">
                <div className="flex items-center justify-between rounded-md bg-gray-800 px-3 py-2">
                  <div>
                    <p className="text-xs text-gray-500">Email</p>
                    <p className="text-sm text-white font-mono">{userEmail}</p>
                  </div>
                  <button
                    onClick={() => copyToClipboard(userEmail, 'email')}
                    className="rounded bg-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-600 transition-colors"
                  >
                    {copied === 'email' ? 'Copied!' : 'Copy'}
                  </button>
                </div>

                {phone && (
                  <div className="flex items-center justify-between rounded-md bg-gray-800 px-3 py-2">
                    <div>
                      <p className="text-xs text-gray-500">Phone</p>
                      <p className="text-sm text-white font-mono">{phone}</p>
                    </div>
                    <button
                      onClick={() => copyToClipboard(phone, 'phone')}
                      className="rounded bg-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-600 transition-colors"
                    >
                      {copied === 'phone' ? 'Copied!' : 'Copy'}
                    </button>
                  </div>
                )}
              </div>

              <button
                onClick={() => { setShowContact(false); setShowEmail(true); }}
                className="flex w-full items-center justify-center gap-2 rounded-md bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-500 transition-colors"
              >
                <Mail className="w-4 h-4" /> Write an email
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {showEmail && (
        <MailComposerDialog
          start={{ mode: 'new', to: userEmail }}
          onClose={() => setShowEmail(false)}
          onSent={() => setShowEmail(false)}
        />
      )}
    </>
  );
}
