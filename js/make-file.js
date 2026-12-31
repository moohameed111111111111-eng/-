// Creating real files from a reply's text, in the browser: Office documents
// (docx/xlsx/pptx), ODF, EPUB, PDF, ZIP/JAR/APK packages and PDF/PNG rasters
// are genuine binary formats built here; plain text/code files pass through.

const enc = new TextEncoder();

// ---------- small helpers ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const extOf = (name) => String(name || '').split('.').pop()?.toLowerCase() || '';
const baseOf = (name) => String(name || 'file').replace(/\.[^.]*$/, '') || 'file';
const isAr = (s) => /[\u0600-\u06FF]/.test(String(s || ''));

// ---------- CRC32 + stored ZIP ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (bytes) => {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const dosNow = () => {
  const d = new Date();
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
};

export function zipStore(entries) {
  const { time, date } = dosNow();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const e of entries) {
    const nameBytes = enc.encode(e.name);
    const data = typeof e.data === 'string' ? enc.encode(e.data) : e.data;
    const crc = crc32(data);
    const head = new Uint8Array(30);
    const dv = new DataView(head.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0x800, true);
    dv.setUint16(8, 0, true);
    dv.setUint16(10, time, true);
    dv.setUint16(12, date, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, data.length, true);
    dv.setUint16(26, nameBytes.length, true);
    chunks.push(head, nameBytes, data);
    const cen = new Uint8Array(46);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.push(cen, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cenSize = central.reduce((a, c) => a + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cenSize, true);
  ev.setUint32(16, offset, true);
  const all = [...chunks, ...central, end];
  const total = all.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of all) { out.set(c, at); at += c.length; }
  return out;
}

// ---------- sections (for zip/jar/apk bodies) ----------
// <<<path/to/file.txt>>> then the file's content, until the next <<<...>>> line.
export function parseSections(source, fallbackName = 'file.txt') {
  const out = [];
  let current = null;
  for (const line of String(source || '').split('\n')) {
    const m = /^\s*<<<\s*([^>]+?)\s*>>>\s*$/.exec(line);
    if (m) {
      if (current) out.push(current);
      const safe = m[1].replace(/^\/+/, '').split('/').filter((p) => p && p !== '..' && p !== '.').join('/') || fallbackName;
      current = { name: safe.slice(0, 200), lines: [] };
    } else if (current) current.lines.push(line);
  }
  if (current) out.push(current);
  return out.length ? out.map((s) => ({ name: s.name, data: s.lines.join('\n').replace(/\n$/, '') })) : [{ name: fallbackName, data: String(source || '') }];
}

// ---------- CSV / markdown tables ----------
export function csvRows(source) {
  const rows = [];
  for (const line of String(source || '').split('\n')) {
    if (/^\s*\|/.test(line) && line.includes('|')) {
      const cells = line.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      rows.push(cells);
    }
  }
  if (rows.length) return rows;
  let row = []; let field = ''; let quoted = false;
  const text = String(source || '').replace(/\r/g, '');
  const pushField = () => { row.push(field); field = ''; };
  const pushRow = () => { pushField(); if (row.some((c) => c.trim() !== '')) rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') pushField();
    else if (ch === '\n') pushRow();
    else field += ch;
  }
  if (field !== '' || row.length) pushRow();
  return rows;
}

// ---------- markdown-ish blocks ----------
function mdBlocks(source) {
  const blocks = [];
  const lines = String(source || '').replace(/\r/g, '').split('\n');
  let para = []; let list = null; let table = null; let code = null;
  const flushPara = () => { if (para.length) { blocks.push({ t: 'p', text: para.join(' ') }); para = []; } };
  const flushList = () => { if (list) { blocks.push({ t: 'list', items: list }); list = null; } };
  const flushTable = () => { if (table) { blocks.push({ t: 'table', rows: table.rows }); table = null; } };
  const flushCode = () => { if (code) { blocks.push({ t: 'code', text: code.join('\n') }); code = null; } };
  const flushAll = () => { flushPara(); flushList(); flushTable(); flushCode(); };
  const isSep = (l) => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.includes('-');
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      if (code) flushCode(); else { flushAll(); code = []; }
      continue;
    }
    if (code) { code.push(l); continue; }
    if (!l.trim()) { flushPara(); flushList(); continue; }
    if (l.includes('|') && isSep(lines[i + 1] || '')) {
      flushPara(); flushList();
      table = { rows: [cells(l)] };
      continue;
    }
    if (table) {
      if (l.includes('|')) { table.rows.push(cells(l)); continue; }
      flushTable();
    }
    const head = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(l);
    if (head) { flushAll(); blocks.push({ t: 'h', level: head[1].length, text: head[2] }); continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(l)) { flushAll(); blocks.push({ t: 'hr' }); continue; }
    const item = /^\s*(?:[-*•+]|\d+[.)])\s+(.*)$/.exec(l);
    if (item) { flushPara(); (list ||= []).push(item[1]); continue; }
    if (/^\s*>/.test(l)) { flushPara(); flushList(); para.push(l.replace(/^\s*>\s?/, '')); continue; }
    flushList();
    para.push(l.trim());
  }
  flushAll();
  return blocks;
}

const inlineRuns = (text) => {
  const parts = [];
  const re = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]]+\]\([^)\s]+\)|__[^_\n]+__)/g;
  let last = 0;
  for (const m of String(text).matchAll(re)) {
    if (m.index > last) parts.push({ text: String(text).slice(last, m.index) });
    const x = m[0];
    if (x.startsWith('**') || x.startsWith('__')) parts.push({ text: x.slice(2, -2), bold: true });
    else if (x.startsWith('*')) parts.push({ text: x.slice(1, -1), italic: true });
    else if (x.startsWith('`')) parts.push({ text: x.slice(1, -1), code: true });
    else parts.push({ text: x.match(/^\[([^\]]+)\]/)[1] });
    last = m.index + x.length;
  }
  if (last < String(text).length) parts.push({ text: String(text).slice(last) });
  return parts.filter((r) => r.text);
};
const plainInline = (text) => inlineRuns(text).map((r) => r.text).join('');

// ---------- DOCX ----------
function docxRun(r) {
  const props = [r.bold ? '<w:b/>' : '', r.italic ? '<w:i/>' : '', r.code ? '<w:rFonts w:ascii="Consolas"/>' : ''].filter(Boolean).join('');
  const jc = props ? `<w:rPr>${props}</w:rPr>` : '';
  return `<w:r>${jc}<w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`;
}
const docParaRuns = (text) => inlineRuns(text).map(docxRun).join('');
function buildDocx(source, name) {
  const body = [];
  for (const b of mdBlocks(source)) {
    if (b.t === 'h') {
      const style = b.level === 1 ? 'Title' : `Heading${Math.min(3, b.level - 1)}`;
      body.push(`<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${docParaRuns(b.text)}</w:p>`);
    } else if (b.t === 'p') body.push(`<w:p>${docParaRuns(b.text)}</w:p>`);
    else if (b.t === 'list') for (const item of b.items) body.push(`<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${docParaRuns(item)}</w:p>`);
    else if (b.t === 'code') for (const line of b.text.split('\n')) body.push(`<w:p>${docxRun({ text: line.replace(/\t/g, '  ') || ' ', code: true })}</w:p>`);
    else if (b.t === 'table') {
      const rows = b.rows.map((cells) => `<w:tr>${cells.map((c) => `<w:tc><w:p>${docParaRuns(c)}</w:p></w:tc>`).join('')}</w:tr>`).join('');
      body.push(`<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="999999"/><w:left w:val="single" w:sz="4" w:color="999999"/><w:bottom w:val="single" w:sz="4" w:color="999999"/><w:right w:val="single" w:sz="4" w:color="999999"/><w:insideH w:val="single" w:sz="4" w:color="999999"/><w:insideV w:val="single" w:sz="4" w:color="999999"/></w:tblBorders></w:tblPr>${rows}</w:tbl>`);
    } else if (b.t === 'hr') body.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="999999"/></w:pBdr></w:pPr></w:p>');
  }
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="52"/><w:b/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="36"/><w:b/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="30"/><w:b/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:rPr><w:sz w:val="26"/><w:b/></w:rPr></w:style></w:styles>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>`;
  return zipStore([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rels },
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: styles },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/_rels/document.xml.rels', data: docRels },
  ]);
}

// ---------- XLSX ----------
const colName = (i) => { let s = ''; i += 1; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };
function buildXlsx(source) {
  const rows = csvRows(source);
  const sheetRows = rows.map((cells, ri) => {
    const cs = cells.map((val, ci) => {
      const ref = `${colName(ci)}${ri + 1}`;
      if (/^-?\d+(\.\d+)?$/.test(String(val).trim())) return `<c r="${ref}"><v>${String(val).trim()}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(val)}</t></is></c>`;
    }).join('');
    return `<row r="${ri + 1}">${cs}</row>`;
  }).join('');
  const lastCol = colName(Math.max(0, ...rows.map((r) => r.length - 1)));
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastCol}${rows.length || 1}"/><sheetData>${sheetRows}</sheetData></worksheet>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`;
  return zipStore([
    { name: '[Content_Types].xml', data: types },
    { name: '_rels/.rels', data: rels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
  ]);
}

// ---------- PPTX ----------
function splitSlides(source) {
  const byHr = String(source || '').split(/^\s*---\s*$/m);
  const chunks = byHr.length > 1 ? byHr : null;
  if (chunks) return chunks.map((c) => c.trim()).filter(Boolean);
  const slides = [];
  let cur = [];
  for (const line of String(source || '').split('\n')) {
    if (/^\s*#\s+/.test(line) && cur.join('').trim()) { slides.push(cur.join('\n')); cur = [line]; }
    else cur.push(line);
  }
  if (cur.join('').trim()) slides.push(cur.join('\n'));
  return slides.length ? slides : [String(source || '')];
}
function slideParts(source) {
  return splitSlides(source).map((chunk) => {
    const lines = chunk.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() !== '' && !/^\s*---\s*$/.test(l));
    let title = '';
    const body = [];
    for (const l of lines) {
      const h = /^\s*#{1,6}\s+(.*)$/.exec(l);
      if (h && !title) title = plainInline(h[1]); else body.push(l.replace(/^\s*(?:[-*•+]|\d+[.)])\s+/, '').replace(/^\s*#{1,6}\s+/, ''));
    }
    if (!title && body.length) title = plainInline(body.shift());
    return { title: title || 'Slide', body: body.map((l) => plainInline(l)) };
  });
}
const pptTextPara = (text, size, bold = false) => `<a:p><a:r><a:rPr lang="en-US" sz="${size}"${bold ? ' b="1"' : ''}/><a:t>${esc(text)}</a:t></a:r></a:p>`;
function buildPptx(source) {
  const slides = slideParts(source);
  const slideXmls = slides.map(({ title, body }) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:nvGrpSpPr><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="274638"/><a:ext cx="10972800" cy="1143000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${pptTextPara(title, 3200, true)}</p:txBody></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="1600200"/><a:ext cx="10972800" cy="4800600"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square"/><a:lstStyle/>${body.length ? body.map((l) => pptTextPara(l, 2000)).join('') : pptTextPara('', 2000)}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
  const sldList = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('');
  const presentation = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldList}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`;
  const presRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>${slides.map((_, i) => `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`).join('')}</Relationships>`;
  const master = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:nvGrpSpPr></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="2000"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`;
  const masterRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>`;
  const layout = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:nvGrpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
  const layoutRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`;
  const theme = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Council"><a:themeElements><a:clrScheme name="Council"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="44546A"/></a:dk2><a:lt2><a:srgbClr val="E7E6E6"/></a:lt2><a:accent1><a:srgbClr val="4472C4"/></a:accent1><a:accent2><a:srgbClr val="ED7D31"/></a:accent2><a:accent3><a:srgbClr val="A5A5A5"/></a:accent3><a:accent4><a:srgbClr val="FFC000"/></a:accent4><a:accent5><a:srgbClr val="5B9BD5"/></a:accent5><a:accent6><a:srgbClr val="70AD47"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme><a:fontScheme name="Council"><a:majorFont><a:latin typeface="Calibri"/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme><a:fmtScheme name="Council"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
  const overrides = slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('');
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/><Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/><Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>${overrides}</Types>`;
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"></cp:coreProperties>`;
  const entries = [
    { name: '[Content_Types].xml', data: types },
    { name: '_rels/.rels', data: rels },
    { name: 'docProps/core.xml', data: core },
    { name: 'ppt/presentation.xml', data: presentation },
    { name: 'ppt/_rels/presentation.xml.rels', data: presRels },
    { name: 'ppt/slideMasters/slideMaster1.xml', data: master },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', data: masterRels },
    { name: 'ppt/slideLayouts/slideLayout1.xml', data: layout },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', data: layoutRels },
    { name: 'ppt/theme/theme1.xml', data: theme },
    ...slides.map((_, i) => ({ name: `ppt/slides/slide${i + 1}.xml`, data: slideXmls[i] })),
    ...slides.map((_, i) => ({ name: `ppt/slides/_rels/slide${i + 1}.xml.rels`, data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>` })),
  ];
  return zipStore(entries);
}

// ---------- ODF ----------
function odfTextContent(source) {
  const parts = [];
  for (const b of mdBlocks(source)) {
    if (b.t === 'h') parts.push(`<text:h text:style-name="H${Math.min(3, b.level)}" text:outline-level="${Math.min(3, b.level)}">${esc(plainInline(b.text))}</text:h>`);
    else if (b.t === 'p') parts.push(`<text:p>${esc(plainInline(b.text))}</text:p>`);
    else if (b.t === 'list') parts.push(`<text:list>${b.items.map((i) => `<text:list-item><text:p>${esc(plainInline(i))}</text:p></text:list-item>`).join('')}</text:list>`);
    else if (b.t === 'code') for (const l of b.text.split('\n')) parts.push(`<text:p text:style-name="Code">${esc(l) || ' '}</text:p>`);
    else if (b.t === 'table') parts.push(`<table:table>${b.rows.map((r) => `<table:table-row>${r.map((c) => `<table:table-cell><text:p>${esc(plainInline(c))}</text:p></table:table-cell>`).join('')}</table:table-row>`).join('')}</table:table>`);
  }
  return parts.join('');
}
function buildOdf(source, kind) {
  const mime = { odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation' }[kind];
  let body = '';
  if (kind === 'ods') {
    const rows = csvRows(source);
    body = `<table:table table:name="Sheet1">${rows.map((cells) => `<table:table-row>${cells.map((v) => (/^-?\d+(\.\d+)?$/.test(String(v).trim()) ? `<table:table-cell office:value-type="float" office:value="${esc(String(v).trim())}"><text:p>${esc(v)}</text:p></table:table-cell>` : `<table:table-cell office:value-type="string"><text:p>${esc(v)}</text:p></table:table-cell>`)).join('')}</table:table-row>`).join('')}</table:table>`;
  } else if (kind === 'odp') {
    body = slideParts(source).map(({ title, body: lines }) => `<draw:page><draw:frame draw:name="title" svg:x="1cm" svg:y="0.7cm" svg:width="23cm" svg:height="2.5cm"><draw:text-box><text:h text:outline-level="1">${esc(title)}</text:h></draw:text-box></draw:frame><draw:frame draw:name="body" svg:x="1cm" svg:y="3.5cm" svg:width="23cm" svg:height="15cm"><draw:text-box>${lines.map((l) => `<text:p>${esc(l)}</text:p>`).join('')}</draw:text-box></draw:frame></draw:page>`).join('');
  } else {
    body = odfTextContent(source);
  }
  const content = `<?xml version="1.0" encoding="UTF-8"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" office:version="1.2"><office:automatic-styles><text:style text:name="Code" style:font-name="monospace"/></office:automatic-styles><office:body>${kind === 'odt' ? `<office:text>${body}</office:text>` : `<office:spreadsheet>${body}</office:spreadsheet>`}</office:body></office:document-content>`;
  if (kind === 'odp') {
    body = body; // presentation body already built
  }
  const contentFinal = kind === 'odp'
    ? content.replace('<office:spreadsheet>', '<office:presentation>').replace('</office:spreadsheet>', '</office:presentation>')
    : content;
  const styles = `<?xml version="1.0" encoding="UTF-8"?><office:document-styles xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2"><office:styles/></office:document-styles>`;
  const meta = `<?xml version="1.0" encoding="UTF-8"?><office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:version="1.2"><office:meta/></office:document-meta>`;
  const manifest = `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/></manifest:manifest>`;
  return zipStore([
    { name: 'mimetype', data: mime },
    { name: 'META-INF/manifest.xml', data: manifest },
    { name: 'content.xml', data: contentFinal },
    { name: 'styles.xml', data: styles },
    { name: 'meta.xml', data: meta },
  ]);
}

// ---------- EPUB ----------
function buildEpub(source, name) {
  const title = (String(source).match(/^\s*#\s+(.+)$/m)?.[1] || baseOf(name)).trim();
  const htmlBlocks = [];
  for (const b of mdBlocks(source)) {
    if (b.t === 'h') htmlBlocks.push(`<h${Math.min(6, b.level)}>${esc(plainInline(b.text))}</h${Math.min(6, b.level)}>`);
    else if (b.t === 'p') htmlBlocks.push(`<p>${esc(plainInline(b.text))}</p>`);
    else if (b.t === 'list') htmlBlocks.push(`<ul>${b.items.map((i) => `<li>${esc(plainInline(i))}</li>`).join('')}</ul>`);
    else if (b.t === 'code') htmlBlocks.push(`<pre>${esc(b.text)}</pre>`);
    else if (b.t === 'table') htmlBlocks.push(`<table>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${esc(plainInline(c))}</td>`).join('')}</tr>`).join('')}</table>`);
  }
  const xhtml = `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml"><head><title>${esc(title)}</title><meta charset="utf-8"/></head><body>${htmlBlocks.join('')}</body></html>`;
  const nav = `<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Contents</title><meta charset="utf-8"/></head><body><nav epub:type="toc"><ol><li><a href="chapter1.xhtml">${esc(title)}</a></li></ol></nav></body></html>`;
  const uuid = `urn:uuid:${[...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  const opf = `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookID" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="BookID">${uuid}</dc:identifier><dc:title>${esc(title)}</dc:title><dc:language>${isAr(source) ? 'ar' : 'en'}</dc:language><meta property="dcterms:modified">2024-01-01T00:00:00Z</meta></metadata><manifest><item id="chap1" href="chapter1.xhtml" media-type="application/xhtml+xml"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest><spine><itemref idref="chap1"/></spine></package>`;
  const container = `<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  return zipStore([
    { name: 'mimetype', data: 'application/epub+zip' },
    { name: 'META-INF/container.xml', data: container },
    { name: 'OEBPS/content.opf', data: opf },
    { name: 'OEBPS/chapter1.xhtml', data: xhtml },
    { name: 'OEBPS/nav.xhtml', data: nav },
  ]);
}

// ---------- PDF ----------
function pdfLines(source) {
  const out = [];
  const wrap = (text, max) => {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let cur = '';
    for (const w of words) {
      if (cur && (cur.length + 1 + w.length) > max) { lines.push(cur); cur = w; }
      else cur = cur ? `${cur} ${w}` : w;
      while (cur.length > max) { lines.push(cur.slice(0, max)); cur = cur.slice(max); }
    }
    if (cur) lines.push(cur);
    return lines.length ? lines : [''];
  };
  for (const b of mdBlocks(source)) {
    if (b.t === 'h') {
      const size = b.level === 1 ? 20 : b.level === 2 ? 16 : 13;
      for (const l of wrap(plainInline(b.text), size >= 16 ? 52 : 68)) out.push({ text: l, size, bold: true });
      out.push({ text: '', size: 8, bold: false });
    } else if (b.t === 'p') for (const l of wrap(plainInline(b.text), 88)) out.push({ text: l, size: 11, bold: false });
    else if (b.t === 'list') for (const item of b.items) for (const l of wrap(plainInline(item), 84)) out.push({ text: `- ${l}`, size: 11, bold: false });
    else if (b.t === 'code') for (const l of b.text.split('\n')) out.push({ text: l, size: 9, bold: false });
    else if (b.t === 'table') for (const row of b.rows) for (const l of wrap(row.map((c) => plainInline(c)).join(' | '), 92)) out.push({ text: l, size: 10, bold: false });
    else if (b.t === 'hr') out.push({ text: '-'.repeat(40), size: 9, bold: false });
  }
  return out.length ? out : [{ text: '', size: 11, bold: false }];
}
const winAnsi = (s) => String(s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/—/g, '-').replace(/•/g, '-')
  .split('').map((ch) => {
    const c = ch.codePointAt(0);
    if (c === 9) return ' ';
    if (c < 32 || (c > 255 && c !== 0x2022)) return c <= 255 ? ' ' : '?';
    return ch;
  }).join('');
const pdfEscape = (s) => winAnsi(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

function buildPdfText(source, name) {
  const lines = pdfLines(source);
  const pages = [];
  let cur = []; let used = 0;
  for (const l of lines) {
    const h = l.size * 1.5;
    if (cur.length && used + h > 720) { pages.push(cur); cur = []; used = 0; }
    cur.push(l); used += h;
  }
  if (cur.length || !pages.length) pages.push(cur);
  const objects = [];
  const setObj = (id, bytes) => { objects[id] = typeof bytes === 'string' ? enc.encode(bytes) : bytes; };
  let nextId = 5; // 1 catalog, 2 pages, 3 font F1, 4 font F2 are reserved
  const pageIds = [];
  for (const pageLines of pages) {
    let stream = '';
    let y = 770;
    for (const l of pageLines) {
      y -= l.size * 1.5;
      if (!l.text) continue;
      stream += `BT /${l.bold ? 'F2' : 'F1'} ${l.size} Tf 48 ${Math.round(y)} Td (${pdfEscape(l.text)}) Tj ET\n`;
    }
    const streamBytes = enc.encode(stream);
    const contentId = nextId++;
    const pageId = nextId++;
    setObj(contentId, new Uint8Array([...enc.encode(`<< /Length ${streamBytes.length} >>\nstream\n`), ...streamBytes, ...enc.encode('\nendstream')]));
    setObj(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  const title = winAnsi((String(source).match(/^\s*#\s+(.+)$/m)?.[1] || baseOf(name)).trim()).replace(/[()<>[\]{}/%]/g, ' ');
  const infoId = nextId++;
  setObj(infoId, `<< /Title (${pdfEscape(title)}) /Producer (AI Council) >>`);
  objects[1] = enc.encode('<< /Type /Catalog /Pages 2 0 R >>');
  objects[2] = enc.encode(`<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  objects[3] = enc.encode('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objects[4] = enc.encode('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  // assemble with xref (all bytes are latin1-safe here)
  const chunks = [];
  let total = 0;
  const push = (b) => { chunks.push(b); total += b.length; };
  push(enc.encode('%PDF-1.4\n'));
  const offsets = [0];
  for (let i = 1; i < objects.length; i++) {
    offsets[i] = total;
    push(enc.encode(`${i} 0 obj\n`));
    push(objects[i]);
    push(enc.encode('\nendobj\n'));
  }
  const xrefAt = total;
  let xref = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  push(enc.encode(xref));
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

function jpegDims(bytes) {
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marker = bytes[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: (bytes[i + 5] << 8) | bytes[i + 6], w: (bytes[i + 7] << 8) | bytes[i + 8] };
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    i += 2 + len;
  }
  return { w: 1240, h: 1754 };
}

function buildPdfImages(images, name) {
  // images: [{bytes, w, h}]
  const objects = [];
  objects[1] = null; objects[2] = null;
  const pageIds = [];
  let nextId = 3;
  for (const img of images) {
    const contentId = nextId + 2;
    const pageId = nextId;
    const imgId = nextId + 1;
    nextId += 3;
    const stream = `q\n595 0 0 842 0 0 cm\n/Im${imgId} Do\nQ\n`;
    objects[contentId] = enc.encode(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
    objects[imgId] = new Uint8Array([...enc.encode(`<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`), ...img.bytes, ...enc.encode('\nendstream')]);
    objects[pageId] = enc.encode(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im${imgId} ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  const infoId = nextId;
  objects[infoId] = enc.encode(`<< /Title (${pdfEscape(baseOf(name))}) /Producer (AI Council) >>`);
  objects[1] = enc.encode('<< /Type /Catalog /Pages 2 0 R >>');
  objects[2] = enc.encode(`<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  const chunks = []; let total = 0;
  const push = (b) => { chunks.push(b); total += b.length; };
  push(enc.encode('%PDF-1.4\n'));
  const offsets = [];
  const maxId = objects.length - 1;
  for (let i = 1; i <= maxId; i++) {
    if (!objects[i]) continue;
    offsets[i] = total;
    push(enc.encode(`${i} 0 obj\n`)); push(objects[i]); push(enc.encode('\nendobj\n'));
  }
  const xrefAt = total;
  let xref = `xref\n0 ${maxId + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= maxId; i++) xref += objects[i] ? `${String(offsets[i]).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n';
  xref += `trailer\n<< /Size ${maxId + 1} /Root 1 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  push(enc.encode(xref));
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

// Browser-only: render the text as page images (so Arabic and every script
// shapes correctly), then wrap the pages into a PDF.
async function buildPdfCanvas(source, name) {
  const lines = pdfLines(source);
  const W = 1654; const H = 2339; const M = 150;
  const pages = [];
  let canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  let ctx = canvas.getContext('2d');
  const blank = () => {
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#111111';
  };
  blank();
  let y = M + 40;
  const newPage = () => { pages.push(canvas); canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; ctx = canvas.getContext('2d'); blank(); y = M + 40; };
  for (const l of lines) {
    const px = Math.round(l.size * 2.4);
    const lh = Math.round(l.size * 2.4 * 1.45);
    if (y + lh > H - M) newPage();
    if (!l.text) { y += lh * 0.6; continue; }
    const rtl = isAr(l.text);
    ctx.font = `${l.bold ? 'bold ' : ''}${px}px Arial, sans-serif`;
    ctx.direction = rtl ? 'rtl' : 'ltr';
    ctx.textAlign = rtl ? 'right' : 'left';
    ctx.fillText(l.text, rtl ? W - M : M, y);
    y += lh;
  }
  pages.push(canvas);
  const images = pages.map((c) => {
    const url = c.toDataURL('image/jpeg', 0.88);
    const b64 = url.split(',')[1];
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const dims = jpegDims(bytes);
    return { bytes, w: dims.w, h: dims.h };
  });
  return buildPdfImages(images, name);
}

async function rasterizeSvg(svg, mime) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return null;
  try {
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
    URL.revokeObjectURL(url);
    let w = img.naturalWidth || 1024; let h = img.naturalHeight || 1024;
    const vb = String(svg).match(/viewBox\s*=\s*"([\d.\s-]+)"/i)?.[1]?.split(/\s+/).map(Number);
    if ((!img.naturalWidth || !img.naturalHeight) && vb?.length === 4) { w = vb[2]; h = vb[3]; }
    const scale = Math.min(1, 2000 / Math.max(w, h));
    w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    const blob = await new Promise((r) => canvas.toBlob(r, mime, 0.92));
    if (!blob) return null;
    return new Uint8Array(await blob.arrayBuffer());
  } catch { return null; }
}

// ---------- SHA1 + Adler32 (for a structurally valid DEX) ----------
function sha1(bytes) {
  const ml = bytes.length;
  const padded = new Uint8Array((((ml + 9 + 63) >> 6) << 6));
  padded.set(bytes);
  padded[ml] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 4, (ml * 8) >>> 0, false);
  dv.setUint32(padded.length - 8, Math.floor(ml / 0x20000000), false);
  let h0 = 0x67452301; let h1 = 0xefcdab89; let h2 = 0x98badcfe; let h3 = 0x10325476; let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  const rol = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 80; i++) w[i] = rol(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    let a = h0; let b = h1; let c = h2; let d = h3; let e = h4;
    for (let i = 0; i < 80; i++) {
      let f; let k;
      if (i < 20) { f = ((b & c) | (~b & d)) >>> 0; k = 0x5a827999; }
      else if (i < 40) { f = (b ^ c ^ d) >>> 0; k = 0x6ed9eba1; }
      else if (i < 60) { f = ((b & c) | (b & d) | (c & d)) >>> 0; k = 0x8f1bbcdc; }
      else { f = (b ^ c ^ d) >>> 0; k = 0xca62c1d6; }
      const tmp = (rol(a, 5) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = rol(b, 30); b = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const ov = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((v, i) => ov.setUint32(i * 4, v, false));
  return out;
}
function adler32(bytes) {
  let a = 1; let b = 0;
  for (let i = 0; i < bytes.length; i++) { a = (a + bytes[i]) % 65521; b = (b + a) % 65521; }
  return ((b << 16) | a) >>> 0;
}
function uleb128(n) {
  const out = [];
  do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; out.push(b); } while (n);
  return new Uint8Array(out);
}
function buildDex(strings) {
  const uniq = [...new Set(strings.filter((s) => s && s.length >= 1).map((s) => String(s).slice(0, 200)))].slice(0, 500);
  const datas = uniq.map((s) => {
    const body = enc.encode(s);
    return new Uint8Array([...uleb128(s.length), ...body, 0]);
  });
  const idsOff = 0x70;
  let dataOff = idsOff + uniq.length * 4;
  const offsets = [];
  let total = dataOff;
  for (const d of datas) { offsets.push(total); total += d.length; }
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(enc.encode('dex\n035\0'), 0);
  dv.setUint32(0x24, total, true);
  dv.setUint32(0x28, 0x70, true);
  dv.setUint32(0x2c, 0x12345678, true);
  dv.setUint32(0x38, uniq.length, true);
  dv.setUint32(0x3c, idsOff, true);
  offsets.forEach((o, i) => dv.setUint32(idsOff + i * 4, o, true));
  let at = dataOff;
  for (const d of datas) { out.set(d, at); at += d.length; }
  out.set(sha1(out.subarray(32)), 12);
  dv.setUint32(8, adler32(out.subarray(12)), true);
  return out;
}

// ---------- binary AndroidManifest.xml ----------
function buildAxml({ packageName, label }) {
  const ANDROID_NS = 'http://schemas.android.com/apk/res/android';
  const strings = [
    'manifest', 'package', 'uses-sdk', 'uses-permission', 'application', 'activity', 'name', 'label', 'exported',
    'minSdkVersion', 'targetSdkVersion', 'versionCode', 'versionName', ANDROID_NS, packageName, label, '1.0',
    'android.permission.INTERNET', '.MainActivity',
  ];
  const idx = (s) => strings.indexOf(s);
  // string pool (UTF-16LE)
  const poolParts = [];
  const offsets = [];
  let dataLen = 0;
  for (const s of strings) {
    offsets.push(dataLen);
    const b = new Uint8Array(2 + s.length * 2 + 2);
    const dv = new DataView(b.buffer);
    dv.setUint16(0, s.length, true);
    for (let i = 0; i < s.length; i++) dv.setUint16(2 + i * 2, s.charCodeAt(i), true);
    poolParts.push(b);
    dataLen += b.length;
  }
  const poolSize = 28 + strings.length * 4 + dataLen;
  const pool = new Uint8Array(poolSize);
  const pdv = new DataView(pool.buffer);
  pdv.setUint16(0, 0x0001, true);
  pdv.setUint16(2, 0x1c, true);
  pdv.setUint32(4, poolSize, true);
  pdv.setUint32(8, strings.length, true);
  pdv.setUint32(20, 28 + strings.length * 4, true);
  offsets.forEach((o, i) => pdv.setUint32(28 + i * 4, o, true));
  let at = 28 + strings.length * 4;
  for (const b of poolParts) { pool.set(b, at); at += b.length; }
  const nsIdx = idx(ANDROID_NS);
  const nsChunk = new Uint8Array(24);
  const ndv = new DataView(nsChunk.buffer);
  ndv.setUint16(0, 0x0100, true);
  ndv.setUint16(2, 16, true);
  ndv.setUint32(4, 24, true);
  ndv.setUint32(12, 0xffffffff, true);
  ndv.setUint32(16, 0xffffffff, true); // no prefix: android attributes reference the URI directly
  ndv.setUint32(20, nsIdx, true);
  const elem = (nameStr, attrs) => {
    const size = 36 + attrs.length * 20;
    const b = new Uint8Array(size);
    const dv = new DataView(b.buffer);
    dv.setUint16(0, 0x0102, true);
    dv.setUint16(2, 16, true);
    dv.setUint32(4, size, true);
    dv.setUint32(12, 0xffffffff, true);
    dv.setUint32(16, 0xffffffff, true);
    dv.setUint32(20, idx(nameStr), true);
    dv.setUint16(24, 20, true);
    dv.setUint16(26, 20, true);
    dv.setUint16(28, attrs.length, true);
    attrs.forEach((a, i) => {
      const o = 36 + i * 20;
      dv.setUint32(o, a.ns ? nsIdx : 0xffffffff, true);
      dv.setUint32(o + 4, idx(a.name), true);
      dv.setUint32(o + 8, a.raw !== undefined ? idx(a.raw) : 0xffffffff, true);
      dv.setUint16(o + 12, 8, true);
      b[o + 15] = a.type;
      dv.setUint32(o + 16, a.data, true);
    });
    return b;
  };
  const INT = 0x10; const STR = 0x03; const BOOL = 0x12;
  const chunks = [
    nsChunk,
    elem('manifest', [
      { name: 'package', raw: packageName, type: STR, data: idx(packageName) },
      { name: 'versionCode', ns: true, type: INT, data: 1 },
      { name: 'versionName', ns: true, raw: '1.0', type: STR, data: idx('1.0') },
    ]),
    elem('uses-sdk', [
      { name: 'minSdkVersion', ns: true, type: INT, data: 21 },
      { name: 'targetSdkVersion', ns: true, type: INT, data: 28 },
    ]),
    elem('uses-permission', [
      { name: 'name', ns: true, raw: 'android.permission.INTERNET', type: STR, data: idx('android.permission.INTERNET') },
    ]),
    elem('application', [
      { name: 'label', ns: true, raw: label, type: STR, data: idx(label) },
    ]),
    elem('activity', [
      { name: 'name', ns: true, raw: '.MainActivity', type: STR, data: idx('.MainActivity') },
      { name: 'exported', ns: true, type: BOOL, data: 1 },
    ]),
  ];
  const total = 8 + pool.length + chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0x0003, true);
  dv.setUint16(2, 8, true);
  dv.setUint32(4, total, true);
  let off = 8;
  out.set(pool, off); off += pool.length;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

function buildApk(source, name) {
  const pkgBase = baseOf(name).toLowerCase().replace(/[^a-z0-9_.]+/g, '_').replace(/^[^a-z]+/, 'app') || 'app';
  const packageName = `com.council.${pkgBase}`.slice(0, 80);
  const label = baseOf(name).slice(0, 40) || 'App';
  const sections = parseSections(source, 'assets/readme.txt');
  const manifest = buildAxml({ packageName, label });
  const dexStrings = [packageName, label, 'MainActivity', 'Hello from AI Council'];
  for (const s of sections) {
    for (const line of String(s.data).split('\n')) if (line.trim().length >= 4) dexStrings.push(line.trim());
  }
  const dex = buildDex(dexStrings);
  const entries = [
    { name: 'AndroidManifest.xml', data: manifest },
    { name: 'classes.dex', data: dex },
    { name: 'META-INF/MANIFEST.MF', data: 'Manifest-Version: 1.0\nCreated-By: AI Council\n' },
    ...sections.map((s) => (s.name.startsWith('assets/') || s.name.includes('/') ? s : { name: `assets/${s.name}`, data: s.data })),
  ];
  return zipStore(entries);
}

// ---------- entry point ----------
const BINARY_MIME = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  epub: 'application/epub+zip',
  pdf: 'application/pdf',
  zip: 'application/zip',
  jar: 'application/java-archive',
  apk: 'application/vnd.android.package-archive',
  aab: 'application/vnd.android.package-archive',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};
export const isMadeBinary = (name) => extOf(name) in BINARY_MIME;

// Builds the real file bytes for binary extensions; returns null for plain
// text formats (the caller then downloads the text as-is).
export async function buildFile(name, source) {
  const ext = extOf(name);
  const text = String(source ?? '');
  try {
    switch (ext) {
      case 'docx': return { bytes: buildDocx(text, name), mime: BINARY_MIME.docx };
      case 'xlsx': return { bytes: buildXlsx(text), mime: BINARY_MIME.xlsx };
      case 'pptx': return { bytes: buildPptx(text), mime: BINARY_MIME.pptx };
      case 'odt': case 'ods': case 'odp': return { bytes: buildOdf(text, ext), mime: BINARY_MIME[ext] };
      case 'epub': return { bytes: buildEpub(text, name), mime: BINARY_MIME.epub };
      case 'pdf': {
        if (typeof document !== 'undefined' && /[^\x00-\xFF]/.test(text)) {
          try { return { bytes: await buildPdfCanvas(text, name), mime: BINARY_MIME.pdf }; } catch { /* text fallback */ }
        }
        return { bytes: buildPdfText(text, name), mime: BINARY_MIME.pdf };
      }
      case 'zip': return { bytes: zipStore(parseSections(text).map((s) => ({ name: s.name, data: s.data }))), mime: BINARY_MIME.zip };
      case 'jar': {
        const entries = parseSections(text, 'data.txt').map((s) => ({ name: s.name, data: s.data }));
        entries.unshift({ name: 'META-INF/MANIFEST.MF', data: 'Manifest-Version: 1.0\nCreated-By: AI Council\n' });
        return { bytes: zipStore(entries), mime: BINARY_MIME.jar };
      }
      case 'apk': case 'aab': return { bytes: buildApk(text, name), mime: BINARY_MIME.apk };
      case 'png': case 'jpg': case 'jpeg': case 'webp': {
        if (/^\s*<svg[\s>]/i.test(text)) {
          const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
          const bytes = await rasterizeSvg(text, mime);
          if (bytes) return { bytes, mime };
        }
        return null;
      }
      default: return null;
    }
  } catch { return null; }
}
