// Baca file CSV / Excel (.xlsx) di browser menjadi daftar baris { namaKolom: nilai }.

const pad = (n) => String(n).padStart(2, '0')
const cell = (v) => {
  if (v === null || v === undefined) return ''
  // Tanggal dari Excel datang sebagai Date (UTC tengah malam).
  if (v instanceof Date) return `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`
  return String(v).trim()
}

/** Parser CSV: mendukung tanda kutip, baris baru di dalam kutip, dan pemisah , ; atau tab (dideteksi otomatis). */
export function parseCSV(text) {
  const src = text.replace(/^﻿/, '')
  const first = src.split(/\r?\n/, 1)[0] || ''
  const count = (ch) => first.split(ch).length - 1
  const sep = count(';') > count(',') && count(';') >= count('\t') ? ';' : count('\t') > count(',') ? '\t' : ','
  const rows = []
  let row = [], cur = '', quoted = false
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { cur += '"'; i++ } else quoted = false }
      else cur += ch
    } else if (ch === '"' && cur === '') quoted = true
    else if (ch === sep) { row.push(cur); cur = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(cur); cur = ''; rows.push(row); row = []
    } else cur += ch
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row) }
  return rows
}

const toObjects = (grid) => {
  const rows = grid.filter(r => r.some(c => cell(c) !== ''))
  if (rows.length < 2) return { headers: rows[0]?.map(cell) || [], rows: [] }
  const headers = rows[0].map(cell)
  return { headers, rows: rows.slice(1).map(r => Object.fromEntries(headers.map((h, i) => [h || `kolom${i + 1}`, cell(r[i])]))) }
}

/** Kembalikan { headers, rows } dari File .csv / .txt / .xlsx / .pdf (tabel). Melempar Error berbahasa Indonesia bila gagal. */
export async function readSheetFile(file) {
  const name = (file.name || '').toLowerCase()
  if (file.size > 10 * 1024 * 1024) throw new Error('File terlalu besar (maksimal 10 MB)')
  if (name.endsWith('.pdf')) return (await import('./pdfTable')).readPdfTable(file)
  if (name.endsWith('.xlsx')) {
    const { readSheet } = await import('read-excel-file/browser')
    let grid
    try { grid = await readSheet(file) } catch { throw new Error('File Excel tidak bisa dibaca. Simpan ulang sebagai .xlsx atau .csv lalu coba lagi.') }
    return toObjects(grid)
  }
  if (name.endsWith('.xls')) throw new Error('Format .xls lama belum didukung. Buka di Excel lalu "Save As" ke .xlsx atau .csv.')
  if (!/\.(csv|txt|tsv)$/.test(name)) throw new Error('Pilih file .xlsx, .csv, atau .pdf')
  return toObjects(parseCSV(await file.text()))
}

/** Unduh data sebagai CSV yang langsung terbuka rapi di Excel (BOM UTF-8). */
// Teks yang diawali = + - @ diberi tanda petik supaya Excel tidak menjalankannya sebagai rumus (angka biasa dibiarkan).
export const csvSafe = (v) => { const s = String(v ?? ''); return /^[=+\-@]/.test(s) && !/^[+-]?\d+([.,]\d+)?$/.test(s) ? "'" + s : s }
export function downloadCSV(filename, lines) {
  const csv = lines.map(l => l.map(v => '"' + csvSafe(v).replace(/"/g, '""') + '"').join(',')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
