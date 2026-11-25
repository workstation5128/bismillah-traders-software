// Saving and opening files. In the Windows app these use the normal Windows save/open windows; in a browser they download.
import { session } from './api.js';
import { printHtml } from './print.js';

export async function saveBase64({ filename, mime, base64 }) {
  if (typeof window.__btSaveFile === 'function') return window.__btSaveFile({ filename, mime, base64 });          // test seam
  if (window.bt?.saveFile) { const r = await window.bt.saveFile({ token: session.token, filename, base64 }); if (!r.ok) throw new Error(r.error || 'Could not save the file.'); return r; }
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)); const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: mime })); a.download = filename; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  return { ok: true, path: filename };
}
/** Save printable HTML as a PDF file. (In a browser: the print window opens; choose "Save as PDF" there.) */
export async function savePdf(html, filename, { landscape = false } = {}) {
  if (typeof window.__btSavePdf === 'function') return window.__btSavePdf(html, filename);                        // test seam
  if (window.bt?.savePdf) { const r = await window.bt.savePdf({ token: session.token, html, filename, landscape }); if (!r.ok) throw new Error(r.error || 'Could not save the PDF.'); return r; }
  await printHtml(html); return { ok: true, viaPrintWindow: true };
}
/** Let the user choose a file. Windows app: returns { file: path }. Browser: returns { text, name } (for JSON). */
export async function pickFile({ title, filters, readText = false } = {}) {
  if (window.bt?.openFile) { const r = await window.bt.openFile({ token: session.token, title, filters }); if (!r.ok) throw new Error(r.error); return r.canceled ? null : { file: r.path, name: r.path.split(/[\\/]/).pop() }; }
  return new Promise((resolve) => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = (filters?.[0]?.extensions || []).map((e) => '.' + e).join(',');
    i.onchange = async () => { const f = i.files[0]; resolve(f ? { name: f.name, text: readText ? await f.text() : undefined } : null); }; i.click();
  });
}
