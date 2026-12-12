/*
 * Member Center sign-in pass, kept on this device.
 * - "Keep me signed in" stores it in localStorage (survives closing the browser);
 *   otherwise sessionStorage (ends when the browser closes).
 * - The pass is signed by the Apps Script. Pages read who is signed in from it;
 *   every change is checked by the Apps Script, which only trusts its own signature.
 * - Remembered passes are renewed at most once a day, which restarts the 90 days.
 */
const MC_ENDPOINT = KOC_CONFIG.endpoint;   // set in config.js
const MC_KEY = 'mcSession';
const MC_TOOLS_KEY = 'mcAdminTools';

/* ?admin=on / ?admin=off switches admin tools on this device, then tidies the address.
   This only changes what's shown; admin rights come from the signed-in email. */
(function () {
    const params = new URLSearchParams(window.location.search);
    const v = (params.get('admin') || '').toLowerCase();
    if (v !== 'on' && v !== 'off') return;
    try { v === 'on' ? localStorage.setItem(MC_TOOLS_KEY, 'on') : localStorage.removeItem(MC_TOOLS_KEY); } catch (e) {}
    params.delete('admin');
    const q = params.toString();
    history.replaceState(null, '', window.location.pathname + (q ? '?' + q : '') + window.location.hash);
})();

const Session = {
    _store(kind) {
        try { return kind === 'local' ? window.localStorage : window.sessionStorage; } catch (e) { return null; }
    },
    _payload(token) {
        try {
            const p = String(token).split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
            return JSON.parse(atob(p));
        } catch (e) { return null; }
    },
    read() {
        for (const kind of ['local', 'session']) {
            const store = this._store(kind);
            const raw = store && store.getItem(MC_KEY);
            if (!raw) continue;
            try {
                const s = JSON.parse(raw);
                const p = this._payload(s.token);
                if (p && p.exp > Date.now()) return s;
            } catch (e) { /* fall through and clear */ }
            store.removeItem(MC_KEY);
        }
        return null;
    },
    save(reply) {
        const s = {
            token: reply.token, memberNumber: reply.memberNumber, firstName: reply.firstName || '',
            admin: !!reply.admin, remember: !!reply.remember, renewedAt: Date.now()
        };
        this.clear();
        const store = this._store(s.remember ? 'local' : 'session');
        if (store) store.setItem(MC_KEY, JSON.stringify(s));
        return s;
    },
    clear() {
        ['local', 'session'].forEach(k => { const st = this._store(k); if (st) st.removeItem(MC_KEY); });
    },
    token() { const s = this.read(); return s ? s.token : ''; },
    isAdmin() { const s = this.read(); return !!(s && s.admin); },
    /** Admin tools show only for an admin who has switched them on for this device (?admin=on). */
    adminTools() {
        if (!this.isAdmin()) return false;
        try { return localStorage.getItem(MC_TOOLS_KEY) === 'on'; } catch (e) { return false; }
    },
    /** The member this page should show: the signed-in member, or (admin only) the one in ?member= */
    pageMember() {
        const s = this.read();
        if (!s) return null;
        const asked = new URLSearchParams(window.location.search).get('member');
        return (this.adminTools() && asked) ? asked : s.memberNumber;
    },
    /** Ask the Apps Script to confirm and renew a remembered pass (at most once a day). */
    async renew(force) {
        const s = this.read();
        if (!s || !s.remember) return s;
        if (!force && Date.now() - (s.renewedAt || 0) < 864e5) return s;
        try {
            const res = await fetch(MC_ENDPOINT, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'session', token: s.token })
            });
            const data = await res.json();
            if (data && data.success) return this.save(data);
            if (data && data.error === 'not_signed_in') { this.clear(); return null; }
        } catch (e) { /* offline or slow: keep the current pass */ }
        return s;
    },
    signOut() {
        this.clear();
        try { localStorage.removeItem(MC_TOOLS_KEY); } catch (e) {}
        try { localStorage.removeItem('mcLastEmail'); } catch (e) {}
        window.location.href = 'landing.html';
    }
};

/* Every "Sign out" link forgets this device. */
document.addEventListener('click', e => {
    const a = e.target.closest && e.target.closest('a.signout');
    if (a) { e.preventDefault(); Session.signOut(); }
});


/* ---------- Login count ----------
   One login is recorded per member per browser tab session (not per page load), so refreshing or coming back from the Verify
   Data wizard does not count again. The flag is set BEFORE the request goes out, so a page that is left straight away (a redirect)
   cannot count twice when the member returns; it is cleared again only if the server definitely did not record the login, so a
   failed call is tried again on the next page load. Nothing here ever throws or blocks the page: the optional wait is a
   ceiling, not a requirement. */
const LoginLog = {
    seen: {},   // in-page fallback for a browser that will not let us use sessionStorage
    key(memberNumber) { return 'loginRecorded_' + memberNumber; },
    has(memberNumber) {
        const k = this.key(memberNumber);
        try { if (sessionStorage.getItem(k)) return true; } catch (e) { /* use the in-page copy */ }
        return !!this.seen[k];
    },
    mark(memberNumber, on) {
        const k = this.key(memberNumber);
        if (on) this.seen[k] = true; else delete this.seen[k];
        try { if (on) sessionStorage.setItem(k, '1'); else sessionStorage.removeItem(k); } catch (e) { /* in-page copy only */ }
    },
    /**
     * send() makes the request and resolves to the server's reply. waitMs (optional) is how long to wait for it before moving
     * on, for use just before leaving the page. Resolves to 'skipped' (already counted this visit), 'sent' (the server recorded
     * it), 'failed' (it did not; will be tried again next time) or 'pending' (still on its way when the wait ran out).
     */
    record(memberNumber, send, waitMs) {
        if (!memberNumber || this.has(memberNumber)) return Promise.resolve('skipped');
        this.mark(memberNumber, true);
        const attempt = Promise.resolve().then(() => send()).then((reply) => {
            if (reply && reply.success === false) throw new Error(reply.error || 'not recorded');
            return 'sent';
        }).catch(() => { this.mark(memberNumber, false); return 'failed'; });
        if (!waitMs) return attempt;
        return Promise.race([attempt, new Promise((resolve) => setTimeout(() => resolve('pending'), waitMs))]);
    }
};

/* ---------------------------------------------------------------------------------------------
   The member list (Membership tab): one careful reader, used by every signed-in page.
   - Row 1 is always the header row (headers=1), even if a header cell is a number or blank.
   - A list that looks wrong (no "Member Number" column, far too few rows) is treated as "can't reach the
     member list", never as "please sign in", so a mistake on the sheet can't send members around in circles.
   --------------------------------------------------------------------------------------------- */
const MC_COUNT_KEY = 'mcMemberCount';
const MC_MIN_ROWS = (typeof KOC_CONFIG !== 'undefined' && KOC_CONFIG.minMemberRows) || 20;   // below this the list is not believed

const MemberList = {
    url() {
        return 'https://docs.google.com/spreadsheets/d/' + KOC_CONFIG.sheetId + '/gviz/tq?tqx=out:json&headers=1&gid=' + KOC_CONFIG.gids.membership;
    },
    _fail(code, message) { const e = new Error(message); e.code = code; return e; },
    /** Turns the sheet's reply into its table, or throws an error with .code: 'unreadable', 'headers' or 'short'. */
    parse(text) {
        const m = String(text || '').match(/setResponse\(([\s\S]*)\);?\s*$/);
        let json = null;
        try { json = m ? JSON.parse(m[1]) : null; } catch (e) { json = null; }
        if (!json || json.status === 'error' || !json.table || !json.table.cols || !json.table.rows) throw this._fail('unreadable', 'The sheet did not return a table');
        const labels = json.table.cols.map(c => String((c && c.label) || '').trim());
        if (labels.indexOf('Member Number') === -1) throw this._fail('headers', 'The Membership tab has no "Member Number" column (row 1 is not read as headers)');
        const n = json.table.rows.length;
        let last = 0;
        try { last = parseInt(localStorage.getItem(MC_COUNT_KEY), 10) || 0; } catch (e) {}
        if (n < MC_MIN_ROWS || (last >= 40 && n < last / 2)) throw this._fail('short', 'The Membership tab returned only ' + n + ' rows' + (last ? ' (last good read: ' + last + ')' : '') + ' - is a filter on, or are rows hidden?');
        try { localStorage.setItem(MC_COUNT_KEY, String(n)); } catch (e) {}
        return json;
    },
    /** Reads and checks the list. Throws (with .code) if it can't be trusted. */
    async read() {
        let text;
        try { text = await (await fetch(this.url())).text(); }
        catch (e) { throw this._fail('unreadable', 'Could not reach the sheet: ' + e.message); }
        return this.parse(text);
    },
    /** A full-screen notice with an optional button row. Used for "can't reach the list", "not found" and maintenance. */
    overlay(title, text, buttons) {
        const old = document.getElementById('mcOverlay'); if (old && old.remove) old.remove();
        const box = document.createElement('div');
        box.id = 'mcOverlay';
        box.setAttribute('role', 'alert');
        box.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#f7f3ea;display:flex;align-items:center;justify-content:center;padding:1.25rem;font-family:Lato,Arial,sans-serif;';
        const card = document.createElement('div');
        card.style.cssText = 'max-width:30rem;width:100%;background:#fff;border:1px solid #d9d2c0;border-radius:12px;padding:1.75rem;text-align:center;box-shadow:0 4px 18px rgba(0,0,0,.08);';
        const h = document.createElement('h1'); h.textContent = title; h.style.cssText = 'font-family:"Crimson Pro",Georgia,serif;font-size:1.6rem;margin:0 0 .75rem;color:#1d3557;';
        const p = document.createElement('p'); p.textContent = text; p.style.cssText = 'font-size:1.1rem;line-height:1.6;margin:0 0 1.25rem;color:#333;';
        card.appendChild(h); card.appendChild(p);
        (buttons || []).forEach(b => {
            const a = document.createElement('button');
            a.type = 'button'; a.textContent = b.label; a.onclick = b.onclick;
            a.style.cssText = 'display:block;width:100%;min-height:52px;margin:.5rem 0 0;font-size:1.1rem;border-radius:8px;cursor:pointer;border:1px solid #1d3557;' +
                (b.quiet ? 'background:#fff;color:#1d3557;' : 'background:#1d3557;color:#fff;');
            card.appendChild(a);
        });
        box.appendChild(card);
        document.body.appendChild(box);
        return box;
    },
    /** Shows the friendly screen for a failed read (kind 'notfound' = the list is fine but this member isn't in it). */
    showProblem(kind, err) {
        if (err) { try { console.error('Member list problem (' + (err.code || 'error') + '):', err); } catch (e) {} }
        const retry = { label: 'Try again', onclick: () => window.location.reload() };
        if (kind === 'notfound') {
            return this.overlay("We couldn't find your record",
                'You are signed in, but we could not find your membership record. Please let the council know and we will look into it.',
                [retry, { label: 'Sign out', quiet: true, onclick: () => Session.signOut() }]);
        }
        return this.overlay("We can't reach the member list right now",
            'This is usually brief. Please wait a minute and try again. Nothing has been lost. If it keeps happening, please let the council know.',
            [retry]);
    }
};

/* ---------------------------------------------------------------------------------------------
   Maintenance switch. Two Assumptions rows: "Maintenance mode" (Yes/No) and "Maintenance message".
   While on, signed-in pages show a friendly notice instead of the page. The Data Administrator is let through
   (and the Apps Script refuses everyone else, which is the real lock). If the setting can't be read, nothing is blocked.
   --------------------------------------------------------------------------------------------- */
const MC_MAINTENANCE_DEFAULT = 'The Member Center is being updated and is temporarily unavailable. Please check back soon.';
const Maintenance = {
    parse(json) {
        const rows = (json && json.table && json.table.rows) || [];
        const find = prefix => {
            const r = rows.find(x => { const c = x.c && x.c[0]; const l = c && (c.v != null ? c.v : c.f); return l && String(l).trim().toLowerCase().replace(/:$/, '').indexOf(prefix) === 0; });
            const c = r && r.c[1];
            return c ? String(c.v != null ? c.v : (c.f || '')).trim() : '';
        };
        const on = /^(yes|y|true|on)$/i.test(find('maintenance mode'));
        return { on: on, message: find('maintenance message') || MC_MAINTENANCE_DEFAULT };
    },
    async read() {
        try {
            const url = 'https://docs.google.com/spreadsheets/d/' + KOC_CONFIG.assumptionsSheetId + '/gviz/tq?tqx=out:json&gid=' + KOC_CONFIG.gids.assumptions;
            const text = await (await fetch(url)).text();
            const m = text.match(/setResponse\(([\s\S]*)\);?\s*$/);
            return m ? this.parse(JSON.parse(m[1])) : { on: false };
        } catch (e) { return { on: false }; }
    },
    /** True when the administrator is signed in, or has this device switched to admin (?admin=on) so they can reach the sign-in page. */
    adminDevice() {
        try { if (Session.isAdmin()) return true; } catch (e) {}
        try { return localStorage.getItem(MC_TOOLS_KEY) === 'on'; } catch (e) { return false; }
    },
    async guard() {
        if (this.adminDevice()) return false;
        const s = await this.read();
        if (!s.on) return false;
        MemberList.overlay('Back soon', s.message, [{ label: 'Check again', onclick: () => window.location.reload() }]);
        return true;
    }
};
const MC_GUARDED_PAGES = ['landing', 'home', 'membership-card', 'verify-wizard', 'pay-dues', 'groups', 'change-pin'];
document.addEventListener('DOMContentLoaded', () => {
    const page = (window.location.pathname.split('/').pop() || '').replace(/\.html$/, '');
    if (MC_GUARDED_PAGES.indexOf(page) !== -1) Maintenance.guard();
});

/* A member whose real number has not come from the Supreme Council yet has a temporary nine-digit number above 999000000.
   Show "Pending" instead of that number. (Same rule as isPendingNumber_ in backend/member-add-addon.gs.) */
const MemberId = {
    isPending(n) {
        const s = String(n == null ? '' : n).trim().replace(/^0+/, '');
        return /^\d{9}$/.test(s) && Number(s) > 999000000;
    },
    label(n) { return MemberId.isPending(n) ? 'Pending' : String(n == null ? '' : n); }
};

/* Avatar initials: first letter of the first name and of the last name. Suffixes and titles ("Jr", "III", "Dr") are skipped. */
function mcInitials(name) {
    const skip = /^(jr|sr|ii|iii|iv|v|esq|md|phd|dr|mr|rev|fr|msgr|deacon|sir)$/i;
    const p = String(name || '').replace(/[^A-Za-z .'-]/g, '').split(/\s+/).map(w => w.replace(/\.+$/, '')).filter(w => w && !skip.test(w));
    if (!p.length) return '?';
    return (p[0][0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
}
