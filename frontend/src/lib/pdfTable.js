// Membaca TABEL feedback dari file PDF (teks, bukan hasil scan) menjadi baris { judulKolom: nilai }.
// Cara kerja: ambil posisi tiap potongan teks → susun jadi baris → cari baris judul kolom
// (mis. "Tanggal | Reseller | Feedback") → setiap teks di bawahnya dimasukkan ke kolom terdekat.

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '')
// Judul kolom yang dikenali (sama dengan yang dikenali server saat impor).
const KNOWN = {
  date: ['tanggal', 'tgl', 'date', 'waktu', 'timestamp', 'tanggalfeedback'],
  reseller: ['reseller', 'namareseller', 'nama', 'namatoko', 'toko', 'mitra', 'namamitra', 'customer', 'pelanggan', 'name'],
  phone: ['wa', 'whatsapp', 'nowa', 'nomorwa', 'hp', 'nohp', 'telepon', 'telp', 'phone', 'nomor', 'nomorhp'],
  category: ['kategori', 'category', 'topik', 'jenis'],
  rating: ['rating', 'nilai', 'skor', 'score', 'bintang', 'kepuasan'],
  text: ['feedback', 'isifeedback', 'isi', 'masukan', 'saran', 'komentar', 'ulasan', 'review', 'keluhan', 'pesan', 'comment', 'kritikdansaran', 'kritiksaran'],
  source: ['sumber', 'source', 'channel', 'kanal', 'via'],
  status: ['status'],
  followUp: ['tindaklanjut', 'followup', 'tindakan', 'respon', 'balasan', 'catatan'],
  no: ['no', 'nomor', 'num'],
}
const fieldOf = (label) => { const n = norm(label); return Object.keys(KNOWN).find(f => KNOWN[f].includes(n)) || null }
const FOOTER = /^(halaman|page)\s+\d+(\s+(dari|of)\s+\d+)?$/i

/** Kelompokkan potongan teks satu halaman menjadi baris (atas → bawah), tiap baris urut kiri → kanan. */
function toLines(items) {
  const cells = items.filter(i => i.str && i.str.trim()).map(i => ({ str: i.str.trim(), x: i.transform[4], y: i.transform[5], w: i.width || 0, h: Math.abs(i.transform[3]) || i.height || 8 }))
  cells.sort((a, b) => b.y - a.y || a.x - b.x)
  const lines = []
  for (const c of cells) {
    const last = lines[lines.length - 1]
    if (last && Math.abs(last.y - c.y) <= Math.max(2, c.h * 0.35)) last.cells.push(c)
    else lines.push({ y: c.y, cells: [c] })
  }
  lines.forEach(l => l.cells.sort((a, b) => a.x - b.x))
  return lines
}

/** Gabungkan potongan teks yang berdempetan dalam satu baris (PDF sering memecah satu kata/kalimat). */
function mergeAdjacent(cells) {
  const out = []
  for (const c of cells) {
    const p = out[out.length - 1]
    if (p && c.x - (p.x + p.w) < Math.max(2.5, p.h * 0.45)) { p.str += (c.x - (p.x + p.w) > 0.8 ? ' ' : '') + c.str; p.w = c.x + c.w - p.x }
    else out.push({ ...c })
  }
  return out
}

/** Baris judul = baris yang memuat kolom Feedback dan kolom Reseller (plus kolom lain yang dikenali). */
function detectHeader(line) {
  const cols = mergeAdjacent(line.cells).map(c => ({ label: c.str, field: fieldOf(c.str), x: c.x, end: c.x + c.w }))
  const fields = cols.map(c => c.field).filter(Boolean)
  if (!fields.includes('text') || !fields.includes('reseller') || new Set(fields).size !== fields.length) return null
  return cols.filter(c => c.field)
}

/** Teks yang melintasi dua kolom atau lebih (judul, paragraf, catatan kaki) bukan bagian tabel. */
const isNoise = (cells, cols) => cells.some(c => cols.filter(k => k.center > c.x && k.center < c.x + c.w).length >= 2)

/**
 * Tentukan batas kiri–kanan tiap kolom. Judul kolom bisa rata tengah sementara isinya rata kiri,
 * jadi batas tidak diambil dari posisi judul saja: semua teks tabel diproyeksikan ke sumbu mendatar,
 * lalu celah kosong tegak di antaranya dipakai sebagai pemisah kolom.
 */
function layout(head, body) {
  const cols = head.map(c => ({ ...c, center: (c.x + c.end) / 2 }))
  const spans = cols.map(c => [c.x, c.end])
  for (const cells of body) if (!isNoise(cells, cols)) for (const c of cells) spans.push([c.x, c.x + c.w])
  spans.sort((a, b) => a[0] - b[0])
  const bands = []
  for (const [a, b] of spans) { const last = bands[bands.length - 1]; if (last && a <= last[1] + 1.5) last[1] = Math.max(last[1], b); else bands.push([a, b]) }
  for (const c of cols) { const band = bands.find(b => c.center >= b[0] && c.center <= b[1]) || [c.x, c.end]; c.lo = band[0]; c.hi = band[1] }
  cols.forEach((c, i) => {
    const prev = cols[i - 1]
    // Dua judul dalam satu pita (isi kolom saling menempel) → belah di tengah antara kedua judul.
    c.from = !prev ? -Infinity : prev.lo === c.lo ? (prev.end + c.x) / 2 : (prev.hi + c.lo) / 2
  })
  cols.forEach((c, i) => { c.to = i === cols.length - 1 ? Infinity : cols[i + 1].from })
  return cols
}

export async function readPdfTable(file) {
  const pdfjs = await import('pdfjs-dist')
  const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  pdfjs.GlobalWorkerOptions.workerSrc = worker
  let pdf
  try { pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise }
  catch (e) { throw new Error(/password/i.test(e?.message || e?.name || '') ? 'PDF dikunci kata sandi. Buka kuncinya dulu lalu coba lagi.' : 'File PDF tidak bisa dibaca (rusak atau bukan PDF).') }
  if (pdf.numPages > 60) throw new Error(`PDF berisi ${pdf.numPages} halaman; maksimal 60 halaman per impor.`)
  let cols = null, anchor = null, textCount = 0
  const records = []
  let cur = null
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p)
    const lines = toLines((await page.getTextContent()).items)
    textCount += lines.length
    // Bagi halaman menjadi potongan: [judul kolom (opsional), baris-baris di bawahnya].
    let head = null, body = []
    const flush = () => {
      if (head) { cols = layout(head, body); anchor = cols.find(c => c.field === 'no') || cols.find(c => c.field === 'date') || cols.find(c => c.field === 'reseller') }
      if (!cols) return
      for (const cells of body) {
        if (isNoise(cells, cols)) continue
        const parts = {}
        for (const c of cells) {
          const mid = c.x + Math.min(c.w, 6) / 2
          const col = cols.find(k => mid >= k.from && mid < k.to) || cols[cols.length - 1]
          parts[col.label] = parts[col.label] ? parts[col.label] + ' ' + c.str : c.str
        }
        // Awal baris data ditandai kolom No / Tanggal (selalu satu baris); kalau tidak ada, kolom Reseller.
        const startsRow = !!parts[anchor.label] && (anchor.field !== 'no' || /^\d+\.?$/.test(parts[anchor.label]))
        if (startsRow) { cur = { ...parts }; records.push(cur) }
        else if (cur) for (const [k, v] of Object.entries(parts)) cur[k] = cur[k] ? cur[k] + ' ' + v : v  // lanjutan teks yang terpotong baris
      }
    }
    for (const line of lines) {
      const h = detectHeader(line)
      if (h) { flush(); head = h; body = []; continue }
      if (line.cells.some(c => FOOTER.test(c.str)) || FOOTER.test(line.cells.map(c => c.str).join(' '))) continue
      body.push(mergeAdjacent(line.cells))
    }
    flush()
  }
  if (!textCount) throw new Error('PDF ini berupa gambar / hasil scan, jadi tulisannya tidak bisa dibaca. Ketik feedback-nya manual, atau salin ke Excel lalu impor.')
  if (!cols) throw new Error('Tabel feedback tidak ditemukan di PDF ini. PDF harus berisi tabel dengan judul kolom, minimal "Reseller" dan "Feedback". Untuk PDF berbentuk lain, isi manual atau pindahkan ke Excel.')
  const headers = cols.filter(c => c.field !== 'no').map(c => c.label)
  const rows = records.map(r => Object.fromEntries(headers.map(h => { const v = (r[h] || '').trim(); return [h, /^[-–—]$/.test(v) ? '' : v] })))
    .filter(r => Object.values(r).some(Boolean))
  return { headers, rows }
}
