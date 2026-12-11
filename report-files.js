/*
 * Report files, built in the browser: CSV, Excel (.xlsx) and PDF from a table (a list of column names and rows of text).
 * No libraries and nothing leaves the device: the page asks the Apps Script for the rows, then builds the file here.
 *  - csv:  UTF-8 with a byte-order mark so Excel shows accents correctly.
 *  - xlsx: every cell is stored as text, so no member number, phone or ZIP is turned into a number or a date, and nothing typed can run as a formula.
 *  - pdf:  landscape Letter, repeating header row, page numbers; each column is as wide as its longest text and the text shrinks (down to 6.5 pt)
 *          to fit. pdfFits() says whether a report fits that way with nothing cut; the pages offer a PDF only for reports that do.
 */
const ReportFiles = (function () {
    const enc = (s) => new TextEncoder().encode(s);

    /* ---------------- CSV ---------------- */
    function csvCell(v) {
        let s = String(v == null ? '' : v);
        if (/^[=@]/.test(s)) s = "'" + s;                         // a leading = or @ would be read as a formula by Excel
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    function csv(columns, rows) {
        const lines = [columns.map(csvCell).join(',')].concat(rows.map((r) => columns.map((_, i) => csvCell(r[i])).join(',')));
        const body = enc(lines.join('\r\n') + '\r\n');
        const out = new Uint8Array(body.length + 3);
        out.set([0xEF, 0xBB, 0xBF], 0); out.set(body, 3);
        return out;
    }

    /* ---------------- ZIP (stored, no compression) ---------------- */
    const CRC = (function () { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
    function crc32(bytes) { let c = 0xFFFFFFFF; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
    function zip(files) {                                         // files: [{ name, data: Uint8Array }]
        const parts = [], central = []; let offset = 0;
        const u16 = (n) => [n & 255, (n >>> 8) & 255], u32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
        files.forEach((f) => {
            const name = enc(f.name), crc = crc32(f.data), size = f.data.length;
            const local = Uint8Array.from([0x50, 0x4B, 3, 4, ...u16(20), ...u16(0), ...u16(0), ...u16(0x21), ...u16(0x58), ...u32(crc), ...u32(size), ...u32(size), ...u16(name.length), ...u16(0)]);
            parts.push(local, name, f.data);
            central.push(Uint8Array.from([0x50, 0x4B, 1, 2, ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u16(0x21), ...u16(0x58), ...u32(crc), ...u32(size), ...u32(size), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), name);
            offset += local.length + name.length + size;
        });
        let cdSize = 0; central.forEach((c) => { cdSize += c.length; });
        const end = Uint8Array.from([0x50, 0x4B, 5, 6, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(offset), ...u16(0)]);
        const all = parts.concat(central, [end]);
        const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0)); let at = 0;
        all.forEach((p) => { out.set(p, at); at += p.length; });
        return out;
    }

    /* ---------------- Excel (.xlsx) ---------------- */
    const xmlEsc = (s) => String(s == null ? '' : s).replace(/[^\u0009\u000A\u000D -퟿-�]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    function colLetters(i) { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
    function sheetName(name) { return String(name || 'Report').replace(/[\[\]:*?\/\\]/g, ' ').trim().slice(0, 31) || 'Report'; }
    function xlsx(columns, rows, name) {
        const cell = (r, c, v, bold) => '<c r="' + colLetters(c) + r + '" t="inlineStr"' + (bold ? ' s="1"' : '') + '><is><t xml:space="preserve">' + xmlEsc(v) + '</t></is></c>';
        let data = '<row r="1">' + columns.map((h, c) => cell(1, c, h, true)).join('') + '</row>';
        rows.forEach((row, i) => { data += '<row r="' + (i + 2) + '">' + columns.map((_, c) => cell(i + 2, c, row[c], false)).join('') + '</row>'; });
        const widths = columns.map((h, c) => { let w = String(h).length; rows.forEach((r) => { w = Math.max(w, String(r[c] == null ? '' : r[c]).length); }); return Math.min(Math.max(w + 2, 8), 50); });
        const cols = '<cols>' + widths.map((w, i) => '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>').join('') + '</cols>';
        const sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
            '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' + cols + '<sheetData>' + data + '</sheetData></worksheet>';
        const files = [
            ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
            ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
            ['xl/workbook.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="' + xmlEsc(sheetName(name)) + '" sheetId="1" r:id="rId1"/></sheets></workbook>'],
            ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
            ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
            ['xl/worksheets/sheet1.xml', sheet]
        ];
        return zip(files.map((f) => ({ name: f[0], data: enc(f[1]) })));
    }

    /* ---------------- PDF ---------------- */
    // Helvetica character widths (thousandths of an em) for the printable ASCII characters 32..126.
    const HW = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
    const WIN = { '\u2018': '\u0091', '\u2019': '\u0092', '\u201C': '\u0093', '\u201D': '\u0094', '\u2013': '\u0096', '\u2014': '\u0097', '\u2026': '\u0085', '\u2022': '\u0095' };   // curly quotes, dashes, ellipsis: where they sit in the PDF's Windows text set
    function latin1(s) { return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').replace(/[\u2018\u2019\u201C\u201D\u2013\u2014\u2026\u2022]/g, (c) => WIN[c]).replace(/[^\u0020-\u007E\u0080-\u00FF]/g, '?'); }
    function textWidth(s, size, bold) { let w = 0; for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); w += (c >= 32 && c <= 126 ? HW[c - 32] : 556) * (bold ? 1.06 : 1); } return w * size / 1000; }
    function fit(s, width, size, bold) {
        if (textWidth(s, size, bold) <= width) return s;
        let t = s; while (t.length > 1 && textWidth(t + '...', size, bold) > width) t = t.slice(0, -1);
        return t + '...';
    }
    const pdfEsc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const PDF_W = 792, PDF_M = 36, PDF_PAD = 4, PDF_MIN = 6.5;
    // Each column as wide as its longest text (header or any row), at this font size.
    function naturalWidths(head, body, sz) { return head.map((h, c) => { let w = textWidth(h, sz, true); body.forEach((r) => { w = Math.max(w, textWidth(r[c], sz, false)); }); return w + 2 * PDF_PAD; }); }
    // Pure: true when every column fits across one landscape Letter page at the smallest size with nothing cut.
    function pdfFits(columns, rows) {
        const head = columns.map(latin1), body = (rows || []).map((r) => columns.map((_, i) => latin1(r[i])));
        return naturalWidths(head, body, PDF_MIN).reduce((a, b) => a + b, 0) <= PDF_W - 2 * PDF_M;
    }
    function pdf(title, columns, rows, opts) {
        opts = opts || {};
        const W = PDF_W, H = 612, M = PDF_M, usable = W - 2 * M, pad = PDF_PAD;
        const head = columns.map(latin1);
        const body = rows.map((r) => columns.map((_, i) => latin1(r[i])));
        let size = 9, widths;
        const natural = (sz) => naturalWidths(head, body, sz);
        for (; size >= PDF_MIN; size -= 0.5) { widths = natural(size); if (widths.reduce((a, b) => a + b, 0) <= usable) break; }
        if (size < PDF_MIN) size = PDF_MIN;
        widths = natural(size);
        const total = widths.reduce((a, b) => a + b, 0);
        widths = widths.map((w) => (total > usable ? w * usable / total : w));
        const rowH = size * 1.55, titleBlock = 46, bottom = 40;
        const firstCap = Math.max(1, Math.floor((H - M - titleBlock - rowH - bottom) / rowH));
        const nextCap = Math.max(1, Math.floor((H - M - rowH - bottom) / rowH));
        const pages = []; let i = 0;
        pages.push(body.slice(0, firstCap)); i = firstCap;
        while (i < body.length) { pages.push(body.slice(i, i + nextCap)); i += nextCap; }
        const streams = pages.map((chunk, p) => {
            let y = H - M, s = '';
            if (p === 0) {
                s += 'BT /F2 16 Tf ' + M + ' ' + (y - 14) + ' Td (' + pdfEsc(latin1(title)) + ') Tj ET\n';
                s += 'BT /F1 9 Tf ' + M + ' ' + (y - 30) + ' Td (' + pdfEsc(latin1(opts.subtitle || '')) + ') Tj ET\n';
                y -= titleBlock;
            }
            const rowAt = (cells, top, bold, shade) => {
                if (shade) s += shade + ' rg ' + M + ' ' + (top - rowH) + ' ' + usable + ' ' + rowH + ' re f 0 g\n';
                let x = M;
                cells.forEach((t, c) => { s += 'BT /' + (bold ? 'F2' : 'F1') + ' ' + size + ' Tf ' + (x + pad) + ' ' + (top - rowH + size * 0.42) + ' Td (' + pdfEsc(fit(t, widths[c] - 2 * pad, size, bold)) + ') Tj ET\n'; x += widths[c]; });
            };
            rowAt(head, y, true, '0.86 0.88 0.94'); y -= rowH;
            chunk.forEach((r, k) => { rowAt(r, y, false, k % 2 ? '0.95 0.95 0.95' : null); y -= rowH; });
            s += 'BT /F1 8 Tf ' + (W / 2 - 24) + ' 20 Td (Page ' + (p + 1) + ' of ' + pages.length + ') Tj ET\n';
            return s;
        });
        const objs = [];                                           // 1 catalog, 2 pages, 3 F1, 4 F2, then page + content pairs
        objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
        objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
        objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
        const kids = [];
        streams.forEach((st, p) => {
            const pageNo = 5 + p * 2, contentNo = pageNo + 1;
            kids.push(pageNo + ' 0 R');
            objs[pageNo] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + W + ' ' + H + '] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ' + contentNo + ' 0 R >>';
            objs[contentNo] = '<< /Length ' + st.length + ' >>\nstream\n' + st + 'endstream';
        });
        objs[2] = '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + kids.length + ' >>';
        let out = '%PDF-1.4\n'; const offsets = [];
        for (let n = 1; n < objs.length; n++) { offsets[n] = out.length; out += n + ' 0 obj\n' + objs[n] + '\nendobj\n'; }
        const xref = out.length;
        out += 'xref\n0 ' + objs.length + '\n0000000000 65535 f \n';
        for (let n = 1; n < objs.length; n++) out += String(offsets[n]).padStart(10, '0') + ' 00000 n \n';
        out += 'trailer\n<< /Size ' + objs.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
        const bytes = new Uint8Array(out.length); for (let k = 0; k < out.length; k++) bytes[k] = out.charCodeAt(k) & 255;
        return bytes;
    }

    /* ---------------- saving ---------------- */
    const MIME = { csv: 'text/csv;charset=utf-8', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pdf: 'application/pdf' };
    function fileName(prefix, ext, when) {
        const d = when || new Date();
        const p = (n) => ('0' + n).slice(-2);
        return String(prefix).replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '.' + ext;
    }
    function download(name, bytes, ext) {
        const blob = new Blob([bytes], { type: MIME[ext] });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob); a.download = name;
        document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    }
    return { csv, xlsx, pdf, pdfFits, zip, crc32, fileName, download, colLetters, textWidth };
})();
