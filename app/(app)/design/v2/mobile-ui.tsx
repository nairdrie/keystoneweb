'use client';

/**
 * Phone building blocks for the v2 editor: is this a phone, how much of the
 * screen the keyboard leaves visible, and the bottom sheet everything opens in.
 */
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { X } from 'lucide-react';

/** Narrow screens, plus phones held sideways. */
const PHONE = '(max-width: 767px), (max-height: 500px) and (pointer: coarse)';

export function useIsPhone(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const q = window.matchMedia(PHONE);
      q.addEventListener('change', onChange);
      return () => q.removeEventListener('change', onChange);
    },
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
}

/** What can actually be seen, in the same coordinates as getBoundingClientRect. */
export interface Visible { top: number; bottom: number; keyboard: number }

/** Phone keyboards cover the page instead of resizing it, so follow the visual viewport. */
export function useVisible(shell: React.RefObject<HTMLElement | null>, enabled: boolean): Visible | null {
  const [visible, setVisible] = useState<Visible | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!enabled || !vv) return;
    const read = () => {
      // Pinch-zoomed in: that's the owner looking closer, not the keyboard.
      if (vv.scale > 1.05) { setVisible(null); return; }
      const top = Math.round(vv.offsetTop);
      const bottom = Math.round(vv.offsetTop + vv.height);
      const covered = Math.round((shell.current?.getBoundingClientRect().bottom ?? bottom) - bottom);
      // Smaller differences are the browser's own bars sliding in and out.
      const next = { top, bottom, keyboard: covered > 80 ? covered : 0 };
      setVisible((v) => (v && v.top === next.top && v.bottom === next.bottom && v.keyboard === next.keyboard ? v : next));
    };
    read();
    vv.addEventListener('resize', read);
    vv.addEventListener('scroll', read);
    return () => { vv.removeEventListener('resize', read); vv.removeEventListener('scroll', read); };
  }, [enabled, shell]);
  return visible;
}

/**
 * iOS zooms the page when text smaller than 16px gets the keyboard, including
 * the site's own text in the canvas. maximum-scale stops only that there
 * (pinch zoom still works); elsewhere it would block pinch zoom, so iOS only.
 */
export function useNoFocusZoom(enabled: boolean) {
  useEffect(() => {
    const ios = /iP(hone|od|ad)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const meta = document.querySelector<HTMLMetaElement>('meta[name=viewport]');
    if (!enabled || !ios || !meta) return;
    const before = meta.content;
    meta.content = `${before}, maximum-scale=1`;
    return () => { meta.content = before; };
  }, [enabled]);
}

export interface PhoneUi {
  phone: boolean;
  /** Height of the keyboard (or anything else covering the bottom of the editor). */
  keyboard: number;
  /** Height left between the top of what's visible and the keyboard. */
  height: number;
  /** A sheet that leaves the site visible says how tall it is, so the canvas can scroll clear of it. */
  setCover: (id: string, height: number | null) => void;
}

export const PhoneContext = createContext<PhoneUi>({ phone: false, keyboard: 0, height: 0, setCover: () => {} });
export const usePhoneUi = () => useContext(PhoneContext);

/** Report an element's height as covering the canvas while it's mounted. */
export function useCover(id: string, ref: React.RefObject<HTMLElement | null>, on: boolean) {
  const { setCover } = usePhoneUi();
  useEffect(() => {
    const el = ref.current;
    if (!on || !el) return;
    const read = () => setCover(id, el.offsetHeight);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => { watch.disconnect(); setCover(id, null); };
  }, [id, ref, on, setCover]);
}

/** Sizes that hold for every control on a phone: no zoom on focus, fingers fit. */
export const PHONE_CSS = `
.ks-phone :is(input:not([type=checkbox]):not([type=radio]):not([type=color]),select,textarea){font-size:16px!important}
.ks-phone :is(button,select,input:not([type=checkbox]):not([type=radio]):not([type=file])){min-height:44px}
.ks-phone button.ks-tight{min-height:32px!important;min-width:32px}
.ks-phone button{touch-action:manipulation}
.ks-phone input:is([type=checkbox],[type=radio]){width:22px;height:22px}
.ks-phone label:has(>input[type=checkbox]){min-height:44px}
.ks-phone :is(button,a){-webkit-tap-highlight-color:transparent}
@keyframes ks-sheet-in{from{transform:translateY(24px);opacity:0}to{transform:none;opacity:1}}
.ks-sheet{animation:ks-sheet-in .18s ease-out}
@media(prefers-reduced-motion:reduce){.ks-sheet{animation:none}}
`;

const HALF = 0.55;
const FULL = 0.94;

/**
 * Bottom sheet.
 *  - "half": opens over the lower half with the site still visible and scrollable
 *    above it; drag (or tap) the handle for full height, drag down to close.
 *  - "auto": as tall as its content, over a dimmed page.
 *  - "full": nearly the whole screen, for long forms.
 */
export function Sheet({ title, icon, onClose, children, size = 'auto' }: {
  title: string;
  icon?: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
  size?: 'half' | 'auto' | 'full';
}) {
  const { keyboard, height } = usePhoneUi();
  const ref = useRef<HTMLDivElement>(null);
  const [snap, setSnap] = useState<'half' | 'full'>(size === 'full' ? 'full' : 'half');
  const [dragged, setDragged] = useState<number | null>(null);
  const drag = useRef<{ y: number; from: number; moved: boolean } | null>(null);
  const seeThrough = size === 'half';
  useCover(`sheet:${title}`, ref, seeThrough);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // The keyboard opened: keep the box being typed in above it.
  useLayoutEffect(() => {
    const a = document.activeElement;
    if (keyboard && a && ref.current?.contains(a)) a.scrollIntoView({ block: 'center' });
  }, [keyboard]);

  const full = Math.round(height * FULL);
  // With the keyboard up there's no room for half of a half.
  const resting = snap === 'full' || keyboard ? full : Math.round(height * HALF);
  const panel: React.CSSProperties = size === 'auto' ? { maxHeight: full } : { height: Math.min(full, dragged ?? resting) };

  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest('[data-close]')) return;
    drag.current = { y: e.clientY, from: ref.current?.offsetHeight || 0, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const by = d.y - e.clientY;
    if (Math.abs(by) > 6) d.moved = true;
    if (d.moved && size !== 'auto') setDragged(Math.max(80, d.from + by));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setDragged(null);
    if (!d) return;
    const by = d.y - e.clientY;
    if (!d.moved) { if (size === 'half') setSnap((s) => (s === 'half' ? 'full' : 'half')); return; }
    if (by > 50) setSnap('full');
    else if (by < -50) {
      if (size === 'half' && snap === 'full' && d.from + by > height * 0.35) setSnap('half');
      else onClose();
    }
  };

  return (
    <div className={`fixed inset-0 z-[100] flex flex-col justify-end ${seeThrough ? 'pointer-events-none' : 'bg-slate-950/50'}`} style={{ paddingBottom: keyboard }} onMouseDown={(e) => { if (!seeThrough && e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} role="dialog" aria-modal={!seeThrough} aria-label={title} style={panel} className="ks-sheet pointer-events-auto flex w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-[0_-8px_30px_rgba(15,23,42,.18)]">
        <div className="shrink-0 cursor-grab touch-none select-none border-b border-slate-200 pb-1" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = null; setDragged(null); }}>
          <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-slate-300" aria-hidden="true" />
          <div className="flex items-center gap-2 pl-4 pr-1">
            {icon}
            <h2 className="min-w-0 flex-1 truncate text-base font-semibold text-slate-900">{title}</h2>
            <button data-close onClick={onClose} className="flex h-11 w-11 items-center justify-center rounded-full text-slate-500 active:bg-slate-100" aria-label="Close">
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4" style={{ paddingBottom: 'calc(1rem + env(safe-area-inset-bottom, 0px))' }}>{children}</div>
      </div>
    </div>
  );
}

/** Sheet heights by id → the tallest one covering the canvas right now. */
export function useCovers(): [number, PhoneUi['setCover']] {
  const covers = useRef(new Map<string, number>());
  const [tallest, setTallest] = useState(0);
  const setCover = useCallback((id: string, height: number | null) => {
    if (height === null) covers.current.delete(id); else covers.current.set(id, height);
    setTallest(Math.max(0, ...covers.current.values()));
  }, []);
  return [tallest, setCover];
}
