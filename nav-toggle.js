/*
 * Why Dues quick-link toggle
 * --------------------------
 * Controlled by the "Include Why Dues quicklink" row on the Assumptions tab.
 * Value "Yes" shows the link; anything else (No, blank, or the sheet can't be
 * reached) keeps it hidden. Loaded in <head> so the link never flashes on screen
 * before being hidden.
 */
(function () {
    // Hide immediately, before the page draws
    var style = document.createElement('style');
    style.textContent =
        '.nav-whydues { display:none !important; }' +
        'html.show-whydues .nav-whydues { display:flex !important; }';
    document.head.appendChild(style);

    var SHEET_ID = KOC_CONFIG.assumptionsSheetId;
    var ASSUMPTIONS_GID = KOC_CONFIG.gids.assumptions;
    var url = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID +
              '/gviz/tq?tqx=out:json&gid=' + ASSUMPTIONS_GID;

    fetch(url)
        .then(function (res) { return res.text(); })
        .then(function (text) {
            var match = text.match(/setResponse\(([\s\S]*)\);?\s*$/);
            if (!match) return;
            var rows = JSON.parse(match[1]).table.rows;
            var row = rows.find(function (r) {
                var c = r.c[0];
                var label = c && (c.v || c.f);
                return label && String(label).trim().toLowerCase().indexOf('include why dues quicklink') === 0;
            });
            if (!row) return;
            var cell = row.c[1];
            var value = cell ? String(cell.v != null ? cell.v : (cell.f || '')).trim().toLowerCase() : '';
            if (value === 'yes' || value === 'y' || value === 'true') {
                document.documentElement.classList.add('show-whydues');
            }
        })
        .catch(function () { /* quiet fail — link stays hidden */ });
})();

/*
 * Admin quick-link
 * ----------------
 * One "Admin" tab in the top menu opens the Admin tools page (admin.html), which has a card for each tool the
 * member may use. The tab shows for:
 *  - a Data Administrator who has admin tools switched on (?admin=on), or
 *  - anyone on a device where the Admin page has already shown them at least one tool ("mcAdminConsole" is "on"),
 *    so an editor who is not an administrator can find it once they have the address.
 * The Apps Script decides who may actually use each tool.
 */
(function () {
    var HREF = 'admin.html';
    function flagged() {
        try { return localStorage.getItem('mcAdminConsole') === 'on'; } catch (e) { return false; }
    }
    function show() {
        try {
            if (typeof Session === 'undefined' || !Session.read()) return;
            var ul = document.querySelector('nav ul');
            if (!ul) return;
            if (!(Session.adminTools() || flagged())) return;
            if (ul.querySelector('a[href="' + HREF + '"]')) return;
            var li = document.createElement('li');
            var a = document.createElement('a');
            a.href = HREF;
            a.className = 'navlink preserve-member';
            a.textContent = 'Admin';
            li.appendChild(a);
            ul.appendChild(li);
        } catch (e) { /* the menu simply stays as it is */ }
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show);
    else show();
})();
