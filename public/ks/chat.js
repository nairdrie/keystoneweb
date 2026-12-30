/*
 * Keystone chatbot for agent-built (v2) sites. Loaded by runtime.js on pages that use it.
 *  - ks.chat: the conversation itself, for designs that draw everything their own way
 *  - data-ks-chat: wires an agent's own markup (log, form, toggle, …) to that conversation
 *  - an empty data-ks-chat gets Keystone's ready-made bubble or in-page panel
 * All chats on a page share one conversation, which follows the visitor from page to page.
 * The authoring contract is in lib/v2/guide.ts (topic "chatbot"); answers come from /api/v2/chat.
 */
(function () {
  'use strict';

  window.__ksChat = function (ks, cfg) {
    var published = cfg.mode === 'published';
    var editing = cfg.mode === 'edit';
    var info = cfg.chat || {};
    var enabled = info.enabled !== false;
    var STORE = 'ks_chat_' + cfg.siteId;
    var MAX_LENGTH = 1000;

    // ── Conversation ───────────────────────────────────────────────────────
    var messages = [];
    var conversationId = null;
    var state = 'idle'; // idle | thinking | answering | error
    var opened = false;
    var views = [];
    var listeners = {};

    function restore() {
      if (!published) return;
      try {
        var saved = JSON.parse(sessionStorage.getItem(STORE) || 'null');
        if (!saved || !Array.isArray(saved.messages)) return;
        messages = saved.messages.filter(function (m) { return m && typeof m.text === 'string' && m.text; }).map(function (m) {
          return { role: m.role === 'user' ? 'user' : 'assistant', text: m.text };
        });
        conversationId = saved.conversationId || null;
        opened = !!saved.opened;
      } catch (e) { /* storage blocked */ }
    }
    function persist() {
      if (!published) return;
      try { sessionStorage.setItem(STORE, JSON.stringify({ messages: messages.slice(-60), conversationId: conversationId, opened: opened })); } catch (e) { /* storage blocked */ }
    }
    function emit(type, detail) {
      (listeners[type] || []).slice().forEach(function (fn) {
        try { fn(detail); } catch (e) { console.error('[keystone] chat ' + type, e); }
      });
      try { document.dispatchEvent(new CustomEvent('ks:chat', { detail: Object.assign({ type: type }, detail) })); } catch (e) { /* old browsers */ }
    }
    function copy(m) { return { role: m.role, text: m.text }; }
    function setState(next) {
      if (state === next) return;
      state = next;
      views.forEach(function (v) { v.update(); });
      emit('state', { state: state });
    }
    function changed(message, isNew) {
      views.forEach(function (v) { v.update(); });
      persist();
      emit(isNew ? 'message' : 'text', { message: copy(message) });
    }

    /** Send what the visitor wrote. Resolves with the finished answer. */
    function send(text, options) {
      text = String(text == null ? '' : text).trim().slice(0, MAX_LENGTH);
      if (!text) return Promise.reject(new Error('Nothing to send'));
      if (!enabled) return Promise.reject(new Error('The chat is turned off'));
      if (editing) return Promise.reject(new Error('The chat does not run in the editor'));
      if (state === 'thinking' || state === 'answering') return Promise.reject(new Error('Still answering'));
      var onText = options && options.onText;
      var question = { role: 'user', text: text };
      messages.push(question);
      changed(question, true);
      setState('thinking');
      ks.track('chat_message', {});

      var answer = null;
      var failed = false;
      function add(piece) {
        if (!piece) return;
        var isNew = !answer;
        if (isNew) { answer = { role: 'assistant', text: '' }; messages.push(answer); }
        answer.text += piece;
        if (isNew) setState('answering');
        changed(answer, isNew);
        if (onText) { try { onText(answer.text, piece); } catch (e) { console.error('[keystone] chat onText', e); } }
      }
      function handle(event) {
        if (event.conversationId) conversationId = event.conversationId;
        if (event.type === 'text') add(event.text);
        if (event.type === 'notice') { failed = !!event.retry; add((answer ? '\n\n' : '') + event.text); }
      }

      return (published ? request(text, handle) : demo(handle))
        .catch(function () {
          failed = true;
          add((answer ? '\n\n' : '') + "Sorry, I couldn't answer just now. Please check your connection and try again.");
        })
        .then(function () {
          if (!answer) { failed = true; add("Sorry, I couldn't answer just now. Please try again."); }
          setState(failed ? 'error' : 'idle');
          persist();
          var done = copy(answer);
          emit('answer', { message: done, ok: !failed });
          return done;
        });
    }

    function request(text, handle) {
      return fetch('/api/v2/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ siteId: cfg.siteId, conversationId: conversationId, message: text, path: location.pathname }),
      }).then(function (res) {
        if (!res.ok) {
          return res.json().catch(function () { return {}; }).then(function (body) {
            handle({ type: 'notice', text: body.error || "Sorry, I couldn't answer just now. Please try again.", retry: true });
          });
        }
        var reader = res.body.getReader();
        var decoder = new TextDecoder();
        var rest = '';
        function lines(chunk) {
          rest += chunk;
          var parts = rest.split('\n');
          rest = parts.pop();
          parts.forEach(function (line) { if (line.trim()) handle(JSON.parse(line)); });
        }
        function next() {
          return reader.read().then(function (r) {
            if (r.done) { lines(decoder.decode() + '\n'); return undefined; }
            lines(decoder.decode(r.value, { stream: true }));
            return next();
          });
        }
        return next();
      });
    }

    /** Previews can't reach the site's data: show how an answer looks instead. */
    function demo(handle) {
      var words = ('This is a preview, so here is a sample answer. On the live site I answer from everything on your website, ' +
        'and I can point people to **the right page** with a [link](/).').split(/(?= )/);
      return new Promise(function (resolve) {
        var i = 0;
        setTimeout(function tick() {
          if (i >= words.length) { resolve(); return; }
          handle({ type: 'text', text: words[i++] });
          setTimeout(tick, 35);
        }, 900);
      });
    }

    // ── Text → DOM (never HTML from the model) ─────────────────────────────
    function safeUrl(url) {
      return /^\/(?![/\\])/.test(url) || /^https?:\/\//i.test(url) || /^(tel|mailto):/i.test(url) ? url : null;
    }
    function inline(parent, text) {
      var re = /\[([^\]\n]{1,200})\]\(([^)\s]{1,500})\)|\*\*([^*\n]+)\*\*|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
      var at = 0;
      var m;
      while ((m = re.exec(text))) {
        if (m.index > at) parent.appendChild(document.createTextNode(text.slice(at, m.index)));
        at = m.index + m[0].length;
        if (m[3]) {
          var strong = document.createElement('strong');
          inline(strong, m[3]);
          parent.appendChild(strong);
          continue;
        }
        var url = safeUrl(m[2] || m[4]);
        var label = m[1] || m[4];
        if (!url) { parent.appendChild(document.createTextNode(label)); continue; }
        var a = document.createElement('a');
        a.setAttribute('href', url);
        if (/^https?:/i.test(url) && url.indexOf(location.origin + '/') !== 0) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
        a.textContent = label.replace(/\*\*/g, '');
        parent.appendChild(a);
      }
      if (at < text.length) parent.appendChild(document.createTextNode(text.slice(at)));
    }
    function renderText(el, text, partial) {
      text = String(text || '');
      // While an answer streams in, hold back a link that isn't complete yet.
      if (partial) text = text.replace(/\[[^\]\n]*(\]\([^)\n]*|\])?$/, '').replace(/\*\*([^*\n]*)$/, '$1');
      el.textContent = '';
      var list = null;
      var blank = false;
      text.replace(/\s+$/, '').split('\n').forEach(function (line, i) {
        var item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
        if (item) {
          if (!list) { list = document.createElement(/^\s*\d/.test(line) ? 'ol' : 'ul'); el.appendChild(list); }
          var li = document.createElement('li');
          inline(li, item[1]);
          list.appendChild(li);
          return;
        }
        if (!line.trim()) { blank = !list; if (list) { list = null; blank = false; } return; }
        if (i && !(el.lastChild && /^(UL|OL)$/.test(el.lastChild.nodeName))) {
          el.appendChild(document.createElement('br'));
          if (blank) el.appendChild(document.createElement('br'));
        }
        list = null;
        blank = false;
        inline(el, line.replace(/^#{1,6}\s+/, ''));
      });
    }

    // ── Views: a chat in the page, drawn with the agent's elements ─────────
    function find(root, name) { return root.querySelector('[data-ks-chat-' + name + ']'); }
    function all(root, name) { return Array.prototype.slice.call(root.querySelectorAll('[data-ks-chat-' + name + ']')); }

    /** `host` gets the state attributes; `root` holds the parts (they differ for the ready-made widget). */
    function View(host, root) {
      var self = this;
      this.host = host;
      this.root = root;
      this.log = find(root, 'log');
      this.panel = find(root, 'panel');
      this.form = find(root, 'form');
      this.input = this.form && this.form.querySelector('[name="message"]');
      this.toggles = all(root, 'toggle');
      this.floating = !!(this.panel && this.toggles.length);
      this.usesHidden = !!(this.panel && this.panel.hasAttribute('hidden'));
      this.shown = [];

      if (this.log) {
        var samples = all(this.log, 'message');
        var template = function (role) {
          var el = samples.filter(function (s) { return s.getAttribute('data-ks-chat-message') === role; })[0];
          return el ? el.cloneNode(true) : null;
        };
        this.templates = { assistant: template('assistant'), user: template('user') };
        // The editor keeps the sample conversation, so the owner can see and edit the design.
        if (!editing || root !== host) {
          this.end = samples.length ? samples[samples.length - 1].nextSibling : null;
          this.box = samples.length ? samples[0].parentNode : this.log;
          samples.forEach(function (s) { if (self.end === s) self.end = s.nextSibling; s.parentNode.removeChild(s); });
        }
        if (!this.log.hasAttribute('role')) this.log.setAttribute('role', 'log');
        if (!this.log.hasAttribute('aria-live')) this.log.setAttribute('aria-live', 'polite');
      }

      var chips = find(root, 'suggestions');
      if (chips) {
        var chip = chips.querySelector('[data-ks-chat-suggestion]') || chips.firstElementChild;
        if (chip) {
          var blankChip = chip.cloneNode(true);
          chips.textContent = '';
          (info.suggestions || []).forEach(function (text) {
            var el = blankChip.cloneNode(true);
            var slot = el.querySelector('[data-ks-chat-text]') || el;
            slot.textContent = text;
            var button = el.matches('[data-ks-chat-suggestion]') ? el : el.querySelector('[data-ks-chat-suggestion]') || el;
            button.setAttribute('data-ks-chat-suggestion', text);
            chips.appendChild(el);
          });
        }
      }

      if (this.input) {
        this.input.maxLength = MAX_LENGTH;
        if (!this.input.hasAttribute('autocomplete')) this.input.setAttribute('autocomplete', 'off');
        // Enter sends from a <textarea>; Shift+Enter is a new line.
        this.input.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter' || e.shiftKey || e.isComposing || self.input.nodeName !== 'TEXTAREA') return;
          e.preventDefault();
          submit(self);
        });
      }
      if (this.form) this.form.addEventListener('submit', function (e) { e.preventDefault(); e.stopPropagation(); submit(self); });
      root.addEventListener('click', function (e) { onClick(e, self); });
      root.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && self.floating && opened) { setOpen(false); if (self.toggles[0]) self.toggles[0].focus(); }
      });
    }

    View.prototype.update = function () {
      var thread = [{ role: 'assistant', text: info.welcome || '' }].concat(messages).filter(function (m) { return m.text; });
      var busy = state === 'thinking' || state === 'answering';
      if (this.box) {
        while (this.shown.length > thread.length) { var old = this.shown.pop(); old.el.parentNode.removeChild(old.el); }
        var atEnd = this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 80;
        for (var i = 0; i < thread.length; i++) {
          var m = thread[i];
          var item = this.shown[i];
          var partial = state === 'answering' && i === thread.length - 1;
          if (!item || item.role !== m.role) {
            if (item) item.el.parentNode.removeChild(item.el);
            var el = (this.templates[m.role] || this.templates.assistant || document.createElement('div')).cloneNode(true);
            el.setAttribute('data-ks-chat-message', m.role);
            item = this.shown[i] = { role: m.role, el: el, slot: el.matches('[data-ks-chat-text]') ? el : el.querySelector('[data-ks-chat-text]') || el, text: null };
            this.box.insertBefore(el, this.end && this.end.parentNode === this.box ? this.end : null);
            if (m.role === 'user') atEnd = true;
          }
          if (item.text !== m.text || item.partial !== partial) {
            if (m.role === 'user') item.slot.textContent = m.text;
            else renderText(item.slot, m.text, partial);
            item.text = m.text;
            item.partial = partial;
          }
        }
        if (atEnd) this.log.scrollTop = this.log.scrollHeight;
      }
      var host = this.host;
      host.setAttribute('data-ks-chat-state', state);
      host.setAttribute('data-ks-chat-visible', !this.floating || opened ? 'true' : 'false');
      host.toggleAttribute('data-ks-chat-started', messages.length > 0);
      all(this.root, 'typing').forEach(function (t) { t.hidden = state !== 'thinking'; });
      if (state === 'thinking' && this.log) this.log.scrollTop = this.log.scrollHeight;
      if (this.form) {
        Array.prototype.forEach.call(this.form.querySelectorAll('button:not([type="button"]),input[type="submit"]'), function (b) { b.disabled = busy; });
      }
      if (this.floating) {
        if (this.usesHidden) this.panel.hidden = !opened;
        this.panel.inert = !opened && !editing;
        this.toggles.forEach(function (t) { t.setAttribute('aria-expanded', opened ? 'true' : 'false'); });
      }
    };

    function submit(view) {
      var text = view.input ? view.input.value.trim() : '';
      if (!text || state === 'thinking' || state === 'answering' || editing) return;
      view.input.value = '';
      try { view.input.dispatchEvent(new Event('input', { bubbles: true })); } catch (e) { /* old browsers */ }
      send(text).catch(function () {});
    }

    function onClick(e, view) {
      if (editing) return;
      var t = e.target && e.target.closest ? e.target : null;
      if (!t) return;
      // A preview's sample answer links nowhere.
      if (!published && t.closest('[data-ks-chat-text] a')) { e.preventDefault(); return; }
      var button = t.closest('[data-ks-chat-toggle],[data-ks-chat-open],[data-ks-chat-close],[data-ks-chat-suggestion],[data-ks-chat-reset]');
      if (!button) {
        // On a small screen the chat covers the page: get out of the way when following a link.
        if (view && view.floating && t.closest('[data-ks-chat-text] a[href^="/"]') && matchMedia('(max-width: 640px)').matches) { opened = false; persist(); }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (button.hasAttribute('data-ks-chat-suggestion')) {
        setOpen(true, true);
        send(button.getAttribute('data-ks-chat-suggestion') || button.textContent).catch(function () {});
      } else if (button.hasAttribute('data-ks-chat-reset')) reset();
      else if (button.hasAttribute('data-ks-chat-close')) { setOpen(false); if (view && view.toggles[0]) view.toggles[0].focus(); }
      else setOpen(button.hasAttribute('data-ks-chat-open') ? true : !opened, true);
    }

    function setOpen(next, byVisitor) {
      next = !!next;
      var target = views.filter(function (v) { return v.floating; })[0] || views[0];
      if (next && target && !target.floating) target.host.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
      if (next !== opened) {
        opened = next;
        views.forEach(function (v) { v.update(); if (next && v.log) v.log.scrollTop = v.log.scrollHeight; });
        persist();
        if (next) ks.track('chat_open', {});
        emit(next ? 'open' : 'close', {});
      }
      // Don't pop up the on-screen keyboard on phones.
      if (next && byVisitor && target && target.input && matchMedia('(hover: hover)').matches) setTimeout(function () { target.input.focus({ preventScroll: true }); }, 60);
    }

    function reset() {
      if (state === 'thinking' || state === 'answering') return;
      messages = [];
      conversationId = null;
      state = 'idle';
      views.forEach(function (v) { v.update(); });
      persist();
      emit('reset', {});
    }

    // ── The ready-made design ──────────────────────────────────────────────
    // In a shadow root, so the site's CSS can't break it. Designs restyle it with
    // --ks-chat-* properties or ::part(), or replace it with their own markup.
    function onAccent(color) {
      try {
        var c = document.createElement('canvas');
        c.width = c.height = 1;
        var x = c.getContext('2d');
        x.fillStyle = '#111827';
        x.fillStyle = color;
        x.fillRect(0, 0, 1, 1);
        var d = x.getImageData(0, 0, 1, 1).data;
        var lum = [d[0], d[1], d[2]].map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
        return 0.2126 * lum[0] + 0.7152 * lum[1] + 0.0722 * lum[2] > 0.4 ? '#111' : '#fff';
      } catch (e) { return '#fff'; }
    }
    var ICON = {
      chat: '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-12 7.6L3.5 20.5l1.4-5.1A8.4 8.4 0 1 1 21 11.5Z"/><path d="M8.7 11.7h.01M12.6 11.7h.01M16.5 11.7h.01" stroke-width="2.6"/></svg>',
      close: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
      send: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>',
    };
    var CSS = ':host{--a:var(--ks-chat-accent,var(--ks-chat-default-accent));--on:var(--ks-chat-on-accent,var(--ks-chat-default-on));--bg:var(--ks-chat-bg,#fff);--fg:var(--ks-chat-text,#1b1d21);--r:var(--ks-chat-radius,20px);--soft:color-mix(in srgb,var(--fg) 7%,var(--bg));--line:color-mix(in srgb,var(--fg) 13%,var(--bg));' +
      'font-family:var(--ks-chat-font,inherit);font-size:15px;font-weight:400;font-style:normal;line-height:1.5;letter-spacing:normal;text-transform:none;text-align:left;color:var(--fg)}' +
      ':host([popover]){position:static;display:block;width:auto;height:auto;margin:0;padding:0;border:0;background:none;overflow:visible}' +
      '*{box-sizing:border-box}button,input,textarea{font:inherit;color:inherit;margin:0}button{cursor:pointer;border:0;background:none}[hidden]{display:none!important}' +
      ':focus-visible{outline:2px solid var(--a);outline-offset:2px}textarea:focus-visible{outline:0}' +
      '.bubble{position:fixed;z-index:var(--ks-chat-z,2147482000);bottom:calc(var(--ks-chat-offset,20px) + env(safe-area-inset-bottom));right:var(--ks-chat-offset,20px);width:60px;height:60px;border-radius:50%;background:var(--a);color:var(--on);display:grid;place-items:center;box-shadow:0 8px 28px rgb(0 0 0/.22),0 1px 3px rgb(0 0 0/.2);transition:transform .18s}' +
      '.bubble:hover{transform:scale(1.05)}.left .bubble,.left .panel.float{right:auto;left:var(--ks-chat-offset,20px)}' +
      '.panel{display:flex;flex-direction:column;background:var(--bg);border-radius:var(--r);overflow:hidden;border:1px solid var(--line)}' +
      '.panel.float{position:fixed;z-index:var(--ks-chat-z,2147482000);right:var(--ks-chat-offset,20px);bottom:calc(var(--ks-chat-offset,20px) + 74px + env(safe-area-inset-bottom));width:min(380px,calc(100vw - 32px));height:min(600px,calc(100dvh - 130px));box-shadow:0 24px 70px rgb(0 0 0/.24);animation:in .2s ease-out}' +
      '.panel.inline{height:var(--ks-chat-height,520px);width:100%}' +
      '@keyframes in{from{opacity:0;transform:translateY(12px)}}' +
      '.head{display:flex;align-items:center;gap:10px;padding:14px 12px 14px 18px;background:var(--a);color:var(--on)}.head b{font-weight:650;font-size:16px;line-height:1.25;flex:1}.head button{display:grid;place-items:center;width:40px;height:40px;border-radius:50%}.head button:hover{background:rgb(127 127 127/.25)}.head :focus-visible{outline-color:currentColor}' +
      '.log{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:18px 16px 8px;display:flex;flex-direction:column;gap:10px}' +
      '.msg{max-width:86%;padding:10px 14px;border-radius:calc(var(--r)*.8);background:var(--soft);align-self:flex-start;overflow-wrap:anywhere}.msg[data-ks-chat-message=assistant]{border-bottom-left-radius:5px}.msg[data-ks-chat-message=user]{background:var(--a);color:var(--on);align-self:flex-end;border-bottom-right-radius:5px;white-space:pre-wrap}' +
      '.msg a{color:inherit;font-weight:600;text-decoration:underline;text-underline-offset:2px}.msg ul,.msg ol{margin:6px 0;padding-left:20px}.msg li{margin:3px 0}' +
      '.typing{align-self:flex-start;display:flex;gap:5px;padding:14px;border-radius:calc(var(--r)*.8);background:var(--soft)}.typing i{width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.35;animation:dot 1.1s infinite}.typing i:nth-child(2){animation-delay:.15s}.typing i:nth-child(3){animation-delay:.3s}@keyframes dot{30%{opacity:.9;transform:translateY(-3px)}60%{opacity:.35;transform:none}}' +
      '.chips{display:flex;flex-wrap:wrap;gap:8px;padding:6px 16px 10px}:host([data-ks-chat-started]) .chips{display:none}.chips button{padding:8px 14px;min-height:38px;border:1px solid var(--line);border-radius:999px;font-size:14px;text-align:left}.chips button:hover{border-color:var(--a)}' +
      'form{display:flex;align-items:flex-end;gap:8px;margin:0 12px;padding:6px 6px 6px 14px;border:1px solid var(--line);border-radius:24px}form:focus-within{border-color:var(--a)}textarea{flex:1;min-width:0;height:38px;max-height:120px;padding:8px 0;border:0;outline:0;resize:none;background:none;font-size:16px;line-height:22px}textarea::placeholder{color:inherit;opacity:.6}' +
      'form button{flex:none;width:38px;height:38px;border-radius:50%;background:var(--a);color:var(--on);display:grid;place-items:center}form button:disabled{opacity:.4;cursor:default}' +
      '.note{margin:0;padding:8px 16px 12px;font-size:12px;opacity:.68;text-align:center}' +
      '@media(max-width:480px){.panel.float{left:0!important;right:0!important;bottom:0;width:100%;height:min(88dvh,680px);border-radius:var(--r) var(--r) 0 0;padding-bottom:env(safe-area-inset-bottom)}:host([data-ks-chat-visible=true]) .bubble{display:none}}' +
      '@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}';

    function readyMade(host) {
      var inlinePanel = host.getAttribute('data-ks-chat') === 'inline';
      // One bubble per page, and none where the page has a chat of its own (it would cover it).
      if (!inlinePanel && Array.prototype.some.call(document.querySelectorAll('[data-ks-chat]'), function (other) {
        return other !== host && (other.firstElementChild || other.getAttribute('data-ks-chat') === 'inline' || other.hasAttribute('data-ks-chat-ready'));
      })) return null;
      host.setAttribute('data-ks-chat-ready', inlinePanel ? 'inline' : 'bubble');
      if (editing) host.setAttribute('data-ks-g', '@chat'); // clicking it in the editor points to Admin → Chat
      if (inlinePanel) host.style.display = 'block';
      var accent = info.accent || '#111827';
      host.style.setProperty('--ks-chat-default-accent', accent);

      var shadow = host.attachShadow({ mode: 'open' });
      var style = document.createElement('style');
      style.textContent = CSS;
      var box = document.createElement('div');
      box.className = host.getAttribute('data-ks-chat-position') === 'left' ? 'left' : '';
      box.innerHTML =
        (inlinePanel ? '' : '<button type="button" class="bubble" part="bubble" data-ks-chat-toggle aria-label="Open chat">' + ICON.chat + '</button>') +
        '<section class="panel ' + (inlinePanel ? 'inline' : 'float') + '" part="panel" data-ks-chat-panel' + (inlinePanel ? '' : ' role="dialog" hidden') + '>' +
        '<header class="head" part="header"><b></b>' + (inlinePanel ? '' : '<button type="button" data-ks-chat-close aria-label="Close chat">' + ICON.close + '</button>') + '</header>' +
        '<div class="log" part="log" data-ks-chat-log tabindex="0"><div class="msg" part="message assistant" data-ks-chat-message="assistant" data-ks-chat-text></div><div class="msg" part="message user" data-ks-chat-message="user" data-ks-chat-text></div>' +
        '<div class="typing" data-ks-chat-typing hidden role="status" aria-label="Writing an answer"><i></i><i></i><i></i></div></div>' +
        '<div class="chips" part="suggestions" data-ks-chat-suggestions><button type="button" part="suggestion" data-ks-chat-suggestion></button></div>' +
        '<form part="form" data-ks-chat-form><textarea name="message" rows="1" part="input" placeholder="Ask a question" aria-label="Ask a question"></textarea><button type="submit" part="send" aria-label="Send">' + ICON.send + '</button></form>' +
        '<p class="note" part="note">AI assistant. It can make mistakes.</p></section>';
      var name = info.name || 'Assistant';
      box.querySelector('.head b').textContent = name;
      box.querySelector('.panel').setAttribute('aria-label', name);
      var bubble = box.querySelector('.bubble');
      var area = box.querySelector('textarea');
      area.addEventListener('input', function () { area.style.height = '38px'; area.style.height = Math.min(120, area.scrollHeight) + 'px'; });
      shadow.appendChild(style);
      shadow.appendChild(box);
      // Readable text on whatever the accent works out to (a token, var(), oklch(), …).
      host.style.setProperty('--ks-chat-default-on', onAccent(getComputedStyle(box.querySelector('.head')).backgroundColor));
      // The browser's top layer: nothing on the page can cover the bubble or trap it (z-index, transform, overflow).
      if (!inlinePanel && !editing && host.showPopover) {
        try { host.setAttribute('popover', 'manual'); host.showPopover(); } catch (e) { host.removeAttribute('popover'); }
      }
      var view = new View(host, box);
      if (bubble) {
        var update = view.update;
        view.update = function () { update.call(view); bubble.setAttribute('aria-label', opened ? 'Close chat' : 'Open chat'); };
      }
      return view;
    }

    // ── Public API ─────────────────────────────────────────────────────────
    ks.chat = {
      enabled: enabled,
      name: info.name || '',
      welcome: info.welcome || '',
      suggestions: (info.suggestions || []).slice(),
      send: send,
      messages: function () { return messages.map(copy); },
      state: function () { return state; },
      isOpen: function () { return opened; },
      open: function () { setOpen(true, true); },
      close: function () { setOpen(false); },
      toggle: function () { setOpen(!opened, true); },
      reset: reset,
      /** Writes an answer into an element with its links, bold and lists. The safe way to show message text. */
      render: function (el, text) { renderText(el, text, false); },
      /** message (new), text (the answer grew), answer (finished), state, open, close, reset. Returns an unsubscribe function. */
      on: function (type, fn) {
        (listeners[type] = listeners[type] || []).push(fn);
        return function () { listeners[type] = listeners[type].filter(function (f) { return f !== fn; }); };
      },
    };
    if (!enabled) return;

    restore();
    Array.prototype.forEach.call(document.querySelectorAll('[data-ks-chat]'), function (host) {
      var view = host.firstElementChild ? new View(host, host) : host.getAttribute('data-ks-chat') === 'headless' ? null : readyMade(host);
      if (view) views.push(view);
    });
    views.forEach(function (v) { v.update(); });

    // "Chat with us" buttons and suggested questions anywhere on the page.
    document.addEventListener('click', function (e) {
      if (e.target && e.target.closest && !e.target.closest('[data-ks-chat]')) onClick(e, null);
    });
    if (editing) {
      document.addEventListener('ks:chat-edit-toggle', function () { opened = !opened; views.forEach(function (v) { v.update(); }); });
    }
  };
})();
