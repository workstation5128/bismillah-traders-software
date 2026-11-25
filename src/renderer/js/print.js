// Printing from the UI. In the Windows app this calls the main process (silent printing to a chosen printer is possible);
// in a plain browser it falls back to a hidden frame and the browser's print dialog.
import { session } from './api.js';

export async function listPrinters() {
  if (window.bt?.printers) { const r = await window.bt.printers(session.token); return r.ok ? r.printers : []; }
  return [];
}

/** Resolves when the job was handed to the printer/dialog; throws if printing failed. */
export async function printHtml(html, { silent = false, printerName = '' } = {}) {
  if (typeof window.__btPrint === 'function') return window.__btPrint(html, { silent, printerName });   // test seam
  if (window.bt?.print) {
    const r = await window.bt.print({ token: session.token, html, silent, printerName });
    if (!r.ok) throw new Error(r.error || 'Printing failed');
    return;
  }
  await new Promise((resolve, reject) => {
    const f = document.createElement('iframe'); f.setAttribute('aria-hidden', 'true'); f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); setTimeout(() => { f.remove(); resolve(); }, 1500); } catch (e) { f.remove(); reject(e); } };
    f.srcdoc = html; document.body.append(f);
  });
}

const cache = new Map();
export const resetLogoCache = () => cache.clear();
/** Logo as a data: URI so it prints from a hidden window that has no access to our files. */
export async function logoDataUri(file) {
  if (cache.has(file)) return cache.get(file);
  const blob = await (await fetch(`assets/${file}`)).blob();
  const uri = await new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result); r.readAsDataURL(blob); });
  cache.set(file, uri); return uri;
}

/** Turn any picture into a black-and-white (1-bit, dithered) PNG of the given width, ready for a thermal printer. */
export function monoLogo(dataUri, width) {
  return new Promise((resolve, reject) => {
    const img = new Image(); img.onerror = () => reject(new Error('The logo picture could not be read.'));
    img.onload = () => {
      const w = width, hgt = Math.max(1, Math.round((img.naturalHeight * w) / img.naturalWidth)); const c = document.createElement('canvas'); c.width = w; c.height = hgt; const g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, w, hgt); g.drawImage(img, 0, 0, w, hgt); const d = g.getImageData(0, 0, w, hgt); const gray = new Float32Array(w * hgt);
      for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * d.data[i * 4] + 0.587 * d.data[i * 4 + 1] + 0.114 * d.data[i * 4 + 2];
      for (let y = 0; y < hgt; y++) for (let x = 0; x < w; x++) { const i = y * w + x; const old = gray[i]; const nw = old < 128 ? 0 : 255; const err = old - nw; gray[i] = nw;
        if (x + 1 < w) gray[i + 1] += (err * 7) / 16; if (y + 1 < hgt) { if (x > 0) gray[i + w - 1] += (err * 3) / 16; gray[i + w] += (err * 5) / 16; if (x + 1 < w) gray[i + w + 1] += err / 16; } }
      for (let i = 0; i < gray.length; i++) { const v = gray[i] < 128 ? 0 : 255; d.data[i * 4] = d.data[i * 4 + 1] = d.data[i * 4 + 2] = v; d.data[i * 4 + 3] = 255; }
      g.putImageData(d, 0, 0); resolve(c.toDataURL('image/png'));
    };
    img.src = dataUri;
  });
}
