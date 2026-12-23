import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import DateRange, { PRESETS, rangeLabel } from '../components/DateRange'
import { PageHead } from '../components/Layout'
import { Bar, Confirm, Drawer, Empty, Kpi, Select } from '../components/ui'
import { api, fmtN } from '../lib/api'
import { Skeleton, useFlashNew } from '../lib/motion'
import { downloadCSV, readSheetFile } from '../lib/sheetFile'
import { useStore } from '../lib/store'
import { useDrawer } from '../lib/useDrawer'

const Stars = ({ n }) => n ? <span className="whitespace-nowrap text-brick" title={`Rating ${n} dari 5`} aria-label={`Rating ${n} dari 5`}>{'★'.repeat(n)}<span className="text-line">{'★'.repeat(5 - n)}</span></span> : <span className="text-ink-3">–</span>
const LONG = 160  // lebih dari ini, teks dipotong di tabel dan dibuka lewat "Baca selengkapnya"
/** Teks panjang tanpa baris baru dipecah jadi paragraf pendek (tiap ±3 kalimat) supaya enak dibaca. Hanya tampilan; data tidak diubah. */
export const toParagraphs = (text) => {
  const t = String(text || '').trim()
  if (/\n/.test(t) || t.length < 320) return t.split(/\n+/).map(x => x.trim()).filter(Boolean)
  const sentences = t.match(/[^.!?]+[.!?]+(?=\s|$)|[^.!?]+$/g) || [t]
  const out = []
  let cur = ''
  sentences.forEach((x, i) => { cur += x; if ((i + 1) % 3 === 0 || cur.length > 380) { out.push(cur.trim()); cur = '' } })
  if (cur.trim()) out.push(cur.trim())
  return out
}
/** Sel teks di tabel: maksimal beberapa baris; sisanya dibuka di panel baca. */
const Clip = ({ text, lines = 3, onMore, label }) => {
  if (!text) return <span className="text-ink-3">-</span>
  const long = text.length > LONG || text.split('\n').length > lines
  return (<>
    <div className={'whitespace-pre-line break-words ' + (long ? (lines === 2 ? 'line-clamp-2' : 'line-clamp-3') : '')}>{text}</div>
    {long && <button className="link text-xs mt-1" onClick={onMore} aria-label={label}>Baca selengkapnya</button>}
  </>)
}

function FeedbackRead({ f, statusLabel, canEdit, onEdit, onOpenReseller, onClose }) {
  return (
    <article data-testid="feedback-read">
      <div className="text-[11px] font-bold uppercase tracking-[.12em] text-ink-3">Feedback reseller</div>
      <h2 className="text-xl font-extrabold text-brick pr-8 leading-tight">{f.resellerName}</h2>
      <div className="flex flex-wrap items-center gap-1.5 mt-2">
        <span className="tag">{f.date}</span><span className="tag tag-muted">{f.category}</span><span className="tag tag-muted">{f.source}</span>
        <span className={'tag ' + STATUS_CLS[f.status]}>{statusLabel(f.status)}</span>{f.rating ? <Stars n={f.rating} /> : null}
      </div>
      {(f.pic || f.area) && <div className="text-xs text-ink-3 mt-1.5">{[f.area, f.pic && 'PIC ' + f.pic].filter(Boolean).join(' · ')}</div>}
      <h3 className="text-xs font-bold uppercase tracking-wider text-ink-3 mt-5 mb-2">Isi feedback</h3>
      <div className="bg-white border border-line rounded-xl px-4 py-3 text-[15px] leading-7 max-w-[68ch] space-y-3" data-testid="feedback-read-text">
        {toParagraphs(f.text).map((p, i) => <p key={i} className="break-words">{p}</p>)}
      </div>
      <h3 className="text-xs font-bold uppercase tracking-wider text-ink-3 mt-5 mb-2">Tindak lanjut</h3>
      <div className="text-[14px] leading-6 max-w-[68ch] space-y-2">{f.followUp ? toParagraphs(f.followUp).map((p, i) => <p key={i}>{p}</p>) : <span className="text-ink-3">Belum ada tindak lanjut.</span>}</div>
      <div className="text-[11px] text-ink-3 mt-4">Dicatat oleh {f.by || '-'}{f.imported ? ' · dari impor file' : ''}</div>
      <div className="sticky bottom-0 -mx-6 px-6 py-3 mt-4 bg-cream border-t border-line flex flex-wrap gap-2 justify-end">
        {f.linked && <button className="btn btn-ghost" onClick={onOpenReseller}>Lihat data reseller</button>}
        <button className="btn btn-ghost" onClick={onClose}>Tutup</button>
        {canEdit && <button className="btn btn-primary" onClick={onEdit}>Ubah / isi tindak lanjut</button>}
      </div>
    </article>
  )
}

const STATUS_CLS = { new: 'tag-warn', progress: '', done: 'tag-good' }
const TEMPLATE = [
  ['Tanggal', 'Reseller', 'WA', 'Kategori', 'Rating', 'Feedback', 'Sumber', 'Status', 'Tindak Lanjut'],
  ['2026-11-28', 'Toko Contoh Jaya', '081234567890', 'Produk / Rasa', 5, 'Mozza Balado paling laku, pembeli minta varian pedas level 2', 'WhatsApp', 'Baru', ''],
  ['28/11/2026', 'Warung Bu Sari', '', 'Pengiriman', 2, 'Paket datang telat 2 hari, sebagian sudah mencair', 'Telepon', 'Ditindaklanjuti', 'Sudah dikirim ulang 5 pack'],
]

function FeedbackForm({ initial, meta, resellers, opts, onSaved, onCancel }) {
  const { run } = useStore()
  const [f, setF] = useState(() => initial ? { ...initial, resellerId: initial.linked ? initial.resellerId : '', rating: initial.rating || null }
    : { resellerId: '', resellerName: '', date: meta.today, category: opts.categories[0], rating: null, text: '', source: opts.sources[0], status: 'new', followUp: '' })
  const [manualName, setManualName] = useState(!!initial && !initial.linked)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (k) => (v) => setF(x => ({ ...x, [k]: v }))
  const save = async () => {
    if (busy) return
    if (!manualName && !f.resellerId) return setErr('Pilih reseller, atau centang "Bukan reseller terdaftar" lalu isi namanya')
    if (manualName && !f.resellerName.trim()) return setErr('Isi nama pemberi feedback')
    if (!f.text.trim()) return setErr('Isi feedback wajib diisi')
    setErr(''); setBusy(true)
    const body = { ...f, resellerId: manualName ? '' : f.resellerId, resellerName: manualName ? f.resellerName : '' }
    try {
      await run(() => api(initial ? `/api/feedback/${initial.id}` : '/api/feedback', { method: initial ? 'PUT' : 'POST', body }), initial ? 'Feedback diperbarui' : 'Feedback disimpan')
      onSaved()
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  return (
    <div data-testid="feedback-form">
      <h2 className="text-xl font-extrabold text-brick mb-4 pr-8">{initial ? 'Ubah Feedback' : 'Feedback Baru'}</h2>
      <div className="grid sm:grid-cols-2 gap-3">
        <div className="sm:col-span-2">
          <label className="lbl">Reseller</label>
          {manualName
            ? <input className="inp" aria-label="Nama pemberi feedback" placeholder="Nama toko / orang yang memberi feedback" value={f.resellerName} onChange={e => set('resellerName')(e.target.value)} maxLength={120} />
            : <Select aria-label="Reseller" options={resellers.slice().sort((a, b) => a.name.localeCompare(b.name, 'id')).map(r => ({ value: r.id, label: r.name + (r.area ? ' · ' + r.area : '') }))} value={f.resellerId} onChange={set('resellerId')} placeholder="Pilih reseller…" />}
          <label className="flex items-center gap-2 text-xs text-ink-2 mt-1.5"><input type="checkbox" checked={manualName} onChange={e => setManualName(e.target.checked)} /> Bukan reseller terdaftar (ketik nama manual)</label>
        </div>
        <div><label className="lbl">Tanggal feedback</label><input className="inp" type="date" aria-label="Tanggal feedback" max={meta.today} value={f.date} onChange={e => set('date')(e.target.value)} /></div>
        <div><label className="lbl">Sumber</label><Select aria-label="Sumber" options={opts.sources} value={f.source} onChange={set('source')} /></div>
        <div><label className="lbl">Kategori</label><Select aria-label="Kategori" options={opts.categories} value={f.category} onChange={set('category')} /></div>
        <div><label className="lbl">Rating kepuasan (opsional)</label>
          <div className="flex items-center gap-1" role="radiogroup" aria-label="Rating">
            {[1, 2, 3, 4, 5].map(n => <button key={n} type="button" role="radio" aria-checked={f.rating === n} aria-label={`${n} bintang`} onClick={() => set('rating')(f.rating === n ? null : n)}
              className={'text-2xl leading-none px-0.5 ' + (f.rating && n <= f.rating ? 'text-brick' : 'text-line hover:text-brick-tint')}>★</button>)}
            <span className="text-xs text-ink-3 ml-1">{f.rating ? `${f.rating} dari 5` : 'belum dinilai'}</span>
          </div></div>
        <div className="sm:col-span-2"><label className="lbl">Isi feedback</label><textarea className="inp min-h-[110px]" aria-label="Isi feedback" placeholder="Tulis masukan, saran, atau keluhan reseller apa adanya…" value={f.text} onChange={e => set('text')(e.target.value)} maxLength={2000} /></div>
        <div><label className="lbl">Status</label><Select aria-label="Status" options={opts.statuses.map(s => ({ value: s.id, label: s.label }))} value={f.status} onChange={set('status')} /></div>
        <div className="sm:col-span-2"><label className="lbl">Tindak lanjut (opsional)</label><textarea className="inp min-h-[60px]" aria-label="Tindak lanjut" placeholder="Apa yang sudah / akan dilakukan tim" value={f.followUp} onChange={e => set('followUp')(e.target.value)} maxLength={2000} /></div>
      </div>
      {err && <div className="note mt-3" role="alert">{err}</div>}
      <div className="sticky bottom-0 -mx-6 px-6 py-3 mt-4 bg-cream border-t border-line flex gap-2 justify-end">
        <button className="btn btn-ghost" onClick={onCancel}>Batal</button>
        <button className="btn btn-primary" onClick={save} disabled={busy}>{busy ? 'Menyimpan…' : 'Simpan Feedback'}</button>
      </div>
    </div>
  )
}

function ImportPanel({ onDone, onCancel }) {
  const { run } = useStore()
  const [file, setFile] = useState(null)
  const [rows, setRows] = useState(null)
  const [check, setCheck] = useState(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef(null)
  const pick = async (f) => {
    setErr(''); setCheck(null); setRows(null); setFile(f || null)
    if (!f) return
    setBusy(true)
    try {
      const { rows: parsed, headers } = await readSheetFile(f)
      if (!parsed.length) throw new Error(headers.length ? 'File hanya berisi judul kolom, belum ada baris data' : 'File kosong')
      if (parsed.length > 1000) throw new Error(`File berisi ${fmtN(parsed.length)} baris; maksimal 1.000 baris per impor. Pecah file menjadi beberapa bagian.`)
      setRows(parsed)
      setCheck(await api('/api/feedback/import?dry=true', { method: 'POST', body: { rows: parsed } }))
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  const doImport = async () => {
    if (busy || !rows) return
    setBusy(true)
    try {
      const res = await run(() => api('/api/feedback/import', { method: 'POST', body: { rows } }), '')
      onDone(`${fmtN(res.created)} feedback berhasil diimpor`)
    } catch (e) { setErr(e.message) } finally { setBusy(false) }
  }
  return (
    <div data-testid="feedback-import">
      <h2 className="text-xl font-extrabold text-brick mb-1 pr-8">Impor Feedback dari File</h2>
      <div className="text-[13px] text-ink-2 mb-4">Untuk feedback yang sudah dikumpulkan di Excel, Google Sheets, atau Google Form. Format file: <b>.xlsx</b>, <b>.csv</b>, atau <b>.pdf</b> yang berisi tabel.</div>
      <ol className="text-[13px] list-decimal pl-5 space-y-1.5 mb-4">
        <li>Baris pertama file berisi judul kolom. Kolom wajib: <b>Reseller</b> dan <b>Feedback</b>. Kolom lain opsional: Tanggal, WA, Kategori, Rating (1–5), Sumber, Status, Tindak Lanjut.</li>
        <li>Nama kolom boleh berbeda sedikit (mis. “Nama Toko”, “Saran”, “Tgl”) — sistem mengenalinya otomatis.</li>
        <li>Reseller dicocokkan dari nomor WA atau nama. Yang tidak cocok tetap masuk sebagai nama biasa.</li>
        <li><b>PDF</b>: harus berupa tabel dengan judul kolom (mis. hasil “Save as PDF” dari Excel / Google Sheets, atau laporan Export PDF dari menu ini). PDF hasil scan / foto tidak bisa dibaca. Periksa contoh baris di bawah sebelum mengimpor.</li>
      </ol>
      <button className="btn btn-sm" onClick={() => downloadCSV('template-feedback-reseller.csv', TEMPLATE)}>Unduh template (.csv)</button>
      <div className="mt-4">
        <label className="lbl" htmlFor="fb-file">Pilih file</label>
        <input id="fb-file" ref={input} className="inp" type="file" accept=".csv,.xlsx,.pdf,.txt,.tsv" onChange={e => pick(e.target.files?.[0])} />
      </div>
      {busy && !check && <div className="text-xs text-ink-3 mt-3">Membaca file…</div>}
      {err && <div className="note mt-3" role="alert">{err}</div>}
      {check && <div className="mt-4" data-testid="import-check">
        <div className="card !p-4">
          <div className="font-bold text-[13px]">Hasil pemeriksaan · {file?.name}</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2 text-center">
            {[['Siap diimpor', check.valid, 'text-green-700'], ['Cocok dgn reseller', check.matched, ''], ['Sudah ada (dilewati)', check.skipped, 'text-ink-3'], ['Bermasalah', check.errorCount, check.errorCount ? 'text-brick' : 'text-ink-3']].map(([l, v, c]) =>
              <div key={l} className="bg-white border border-line rounded-lg p-2"><div className={'text-xl font-extrabold tabular-nums ' + c}>{fmtN(v)}</div><div className="text-[11px] text-ink-3">{l}</div></div>)}
          </div>
          {check.preview.length > 0 && <div className="overflow-x-auto mt-3"><table className="table"><thead><tr><th>Tanggal</th><th>Reseller</th><th>Kategori</th><th>Rating</th><th>Feedback</th></tr></thead><tbody>
            {check.preview.map((p, i) => <tr key={i}><td className="whitespace-nowrap">{p.date}</td><td>{p.resellerName}{p.linked && <span className="tag tag-good ml-1.5">cocok</span>}</td><td>{p.category}</td><td><Stars n={p.rating} /></td><td className="max-w-[220px] truncate" title={p.text}>{p.text}</td></tr>)}
          </tbody></table>{check.valid > check.preview.length && <div className="text-[11px] text-ink-3 mt-1">Contoh {check.preview.length} dari {fmtN(check.valid)} baris.</div>}</div>}
          {check.errorCount > 0 && <div className="mt-3"><div className="text-xs font-bold text-brick">Baris yang tidak akan diimpor:</div>
            <ul className="text-xs text-ink-2 list-disc pl-5 mt-1 max-h-32 overflow-y-auto">{check.errors.map(e => <li key={e.row}>Baris {e.row}: {e.error}</li>)}{check.errorCount > check.errors.length && <li>… dan {fmtN(check.errorCount - check.errors.length)} baris lainnya</li>}</ul></div>}
        </div>
      </div>}
      <div className="sticky bottom-0 -mx-6 px-6 py-3 mt-4 bg-cream border-t border-line flex gap-2 justify-end">
        <button className="btn btn-ghost" onClick={onCancel}>Batal</button>
        <button className="btn btn-primary" onClick={doImport} disabled={busy || !check || !check.valid}>{busy && check ? 'Mengimpor…' : check?.valid ? `Impor ${fmtN(check.valid)} feedback` : 'Impor'}</button>
      </div>
    </div>
  )
}

export default function Feedback() {
  const { meta, resellers, can, notify, run } = useStore()
  const [sp, setSp] = useSearchParams()
  const preset = PRESETS.some(x => x.id === sp.get('p')) ? sp.get('p') : 'all'
  const range = preset === 'custom' ? { preset, from: sp.get('from') || '', to: sp.get('to') || '' }
    : (() => { const [from, to] = PRESETS.find(x => x.id === preset).range(meta.today); return { preset, from, to } })()
  const setRange = (v) => { const n = new URLSearchParams(); if (v.preset !== 'all') n.set('p', v.preset); if (v.preset === 'custom') { n.set('from', v.from); n.set('to', v.to) } setSp(n, { replace: true }) }
  const [category, setCategory] = useState('')
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [d, setD] = useState(null)
  const [err, setErr] = useState('')
  const [panel, setPanel] = useState(null)  // null | 'new' | 'import' | {feedback}
  const [del, setDel] = useState(null)
  const [pdfBusy, setPdfBusy] = useState(false)
  const { openDetail, drawer } = useDrawer()
  const key = `${range.from}|${range.to}|${category}|${status}`
  const load = () => api(`/api/feedback?${range.from ? `from=${range.from}&to=${range.to}&` : ''}${category ? 'category=' + encodeURIComponent(category) + '&' : ''}${status ? 'status=' + status : ''}`)
    .then(x => { setD({ ...x, key }); setErr('') }).catch(e => setErr(e.message))
  useEffect(() => { load() }, [key, resellers]) // eslint-disable-line
  const rows = useMemo(() => (d?.feedback || []).filter(f => !q || [f.resellerName, f.text, f.followUp, f.category, f.source].join(' ').toLowerCase().includes(q.toLowerCase())), [d, q])
  const flash = useFlashNew(d ? d.feedback.map(f => f.id) : [], d ? d.key : 'loading')
  if (!d) return err ? <Empty>{err}</Empty> : <Skeleton label="Memuat feedback…" />
  const s = d.summary
  const label = rangeLabel(range.from, range.to)
  const statusLabel = (id) => d.statuses.find(x => x.id === id)?.label || id
  const catMax = Math.max(1, ...s.byCategory.map(c => c.count))
  const rateMax = Math.max(1, ...s.ratings.map(r => r.count))
  const topCat = s.byCategory.slice().sort((a, b) => b.count - a.count)[0]
  const setSt = (f, st) => run(() => api(`/api/feedback/${f.id}`, { method: 'PUT', body: { ...f, resellerId: f.linked ? f.resellerId : '', status: st } }), `Status → ${statusLabel(st)}`).then(load).catch(() => {})
  const exportCSV = () => {
    downloadCSV(`feedback-reseller-${meta.today}.csv`, [
      ['Tanggal', 'Reseller', 'Area', 'PIC', 'Kategori', 'Rating', 'Feedback', 'Sumber', 'Status', 'Tindak Lanjut', 'Dicatat oleh'],
      ...rows.map(f => [f.date, f.resellerName, f.area, f.pic, f.category, f.rating || '', f.text, f.source, statusLabel(f.status), f.followUp, f.by]),
    ])
    notify(`${fmtN(rows.length)} feedback diunduh`)
  }
  const exportPDF = async () => {
    if (pdfBusy) return
    setPdfBusy(true)
    try {
      const { downloadFeedbackPDF } = await import('../lib/feedbackPdf')
      // Bila kategori/status/pencarian aktif, ringkasan dihitung dari baris yang tampil supaya angka di PDF cocok dengan daftarnya.
      const filtered = !!(category || status || q)
      const rated = rows.filter(f => f.rating)
      const sum = !filtered ? s : {
        total: rows.length, avgRating: rated.length ? Math.round(rated.reduce((a, f) => a + f.rating, 0) / rated.length * 100) / 100 : null,
        low: rated.filter(f => f.rating <= 2).length, open: rows.filter(f => f.status !== 'done').length,
        byCategory: d.categories.map(c => { const x = rows.filter(f => f.category === c), r = x.filter(f => f.rating); return { category: c, count: x.length, avg: r.length ? Math.round(r.reduce((a, f) => a + f.rating, 0) / r.length * 100) / 100 : null } }).filter(c => c.count),
      }
      const filters = [category && `kategori ${category}`, status && `status ${statusLabel(status)}`, q && `cari "${q}"`].filter(Boolean)
      await downloadFeedbackPDF({ rows, summary: sum, company: meta.settings.company?.name, periodLabel: label, filters, statusLabel, today: meta.today, filename: `feedback-reseller-${meta.today}.pdf` })
      notify(`PDF ${fmtN(rows.length)} feedback diunduh`)
    } catch (e) { notify('Gagal membuat PDF: ' + e.message) } finally { setPdfBusy(false) }
  }
  const remove = async () => { try { await run(() => api(`/api/feedback/${del.id}`, { method: 'DELETE' }), 'Feedback dihapus'); setDel(null); load() } catch {} }
  return (
    <>
      <PageHead title="<b>Feedback</b> Reseller" sub="Masukan, saran, dan keluhan dari reseller: isi manual satu per satu atau impor dari file Excel / CSV / PDF.">
        <DateRange value={range} onChange={setRange} today={meta.today} />
        <button className="btn btn-ghost" onClick={exportCSV} disabled={!rows.length}>Export CSV</button>
        <button className="btn btn-ghost" onClick={exportPDF} disabled={!rows.length || pdfBusy}>{pdfBusy ? 'Membuat PDF…' : 'Export PDF'}</button>
        {can.write && <button className="btn" onClick={() => setPanel('import')}>Impor File</button>}
        {can.write && <button className="btn btn-primary" onClick={() => setPanel('new')}>+ Feedback</button>}
      </PageHead>
      <div className="flex flex-wrap items-center gap-2 mb-3"><span className="tag">Periode: {label}</span>{err && <span className="text-xs text-brick">{err}</span>}</div>
      <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-4" data-testid="feedback-kpis">
        <Kpi label="Total Feedback" value={fmtN(s.total)} sub={topCat ? `terbanyak: ${topCat.category} (${fmtN(topCat.count)})` : 'belum ada feedback'} />
        <Kpi label="Rating Rata-rata" value={s.avgRating ? s.avgRating.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + ' / 5' : '–'} sub={`${fmtN(s.rated)} feedback dengan rating`} />
        <Kpi label="Rating Rendah (1–2)" value={fmtN(s.low)} sub={`${fmtN(s.high)} rating tinggi (4–5)`} />
        <Kpi label="Belum Selesai" value={fmtN(s.open)} sub={`${fmtN(s.byStatus.new)} baru · ${fmtN(s.byStatus.progress)} ditindaklanjuti`} />
      </div>
      <div className="grid lg:grid-cols-2 gap-4 mt-4">
        <div className="card"><h3 className="card-title">Feedback per Kategori</h3><div className="hint">Jumlah feedback dan rating rata-rata tiap kategori · {label}</div>
          <div className="flex flex-col gap-2">{s.byCategory.length ? s.byCategory.map(c => <Bar key={c.category} label={c.category} value={c.count} max={catMax} extra={`${fmtN(c.count)}${c.avg ? ' · ★ ' + c.avg.toLocaleString('id-ID') : ''}`} />) : <Empty>Belum ada feedback pada periode ini</Empty>}</div></div>
        <div className="card"><h3 className="card-title">Sebaran Rating</h3><div className="hint">Dari {fmtN(s.rated)} feedback yang diberi rating</div>
          <div className="flex flex-col gap-2">{s.rated ? s.ratings.map(r => <Bar key={r.rating} label={'★'.repeat(r.rating)} value={r.count} max={rateMax} />) : <Empty>Belum ada rating</Empty>}</div></div>
      </div>
      <div className="card mt-4">
        <div className="flex flex-wrap gap-2 items-center mb-3 [&>*]:w-auto [&>*]:min-w-[150px]">
          <input className="inp" placeholder="Cari reseller / isi feedback…" value={q} onChange={e => setQ(e.target.value)} />
          <Select aria-label="Filter kategori" options={d.categories} value={category} onChange={setCategory} placeholder="Semua kategori" />
          <Select aria-label="Filter status" options={d.statuses.map(x => ({ value: x.id, label: x.label }))} value={status} onChange={setStatus} placeholder="Semua status" />
          <span className="ml-auto text-xs text-ink-3 !min-w-0">{fmtN(rows.length)} feedback</span>
        </div>
        {rows.length ? <div className="overflow-x-auto"><table className="table" data-testid="feedback-table"><thead><tr>
          <th>Tanggal</th><th>Reseller</th><th>Kategori</th><th>Rating</th><th>Feedback</th><th>Sumber</th><th>Status</th><th>Tindak Lanjut</th><th></th></tr></thead><tbody className="[&_td]:align-top">
          {rows.map(f => <tr key={f.id} className={flash(f.id)}>
            <td className="whitespace-nowrap">{f.date}</td>
            <td>{f.linked ? <button className="link" onClick={() => openDetail(f.resellerId)}>{f.resellerName}</button> : <b>{f.resellerName}</b>}{f.pic && <><br /><small className="text-ink-3">{f.pic}</small></>}</td>
            <td><span className="tag tag-muted">{f.category}</span></td>
            <td><Stars n={f.rating} /></td>
            <td className="min-w-[240px] max-w-[420px]"><Clip text={f.text} onMore={() => setPanel({ read: f })} label={`Baca selengkapnya feedback ${f.resellerName}`} /></td>
            <td className="whitespace-nowrap">{f.source}</td>
            <td>{can.write ? <select className="inp !w-auto !py-1 text-xs" aria-label={`Status feedback ${f.resellerName}`} value={f.status} onChange={e => setSt(f, e.target.value)}>{d.statuses.map(x => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
              : <span className={'tag ' + STATUS_CLS[f.status]}>{statusLabel(f.status)}</span>}</td>
            <td className="min-w-[140px] max-w-[220px] text-ink-2"><Clip text={f.followUp} lines={2} onMore={() => setPanel({ read: f })} label={`Baca selengkapnya tindak lanjut ${f.resellerName}`} /></td>
            <td className="whitespace-nowrap">{can.write && <button className="btn btn-sm" onClick={() => setPanel(f)}>Ubah</button>}{can.cms && <button className="btn btn-sm btn-ghost ml-1" onClick={() => setDel(f)}>Hapus</button>}</td></tr>)}
        </tbody></table></div> : <Empty>Belum ada feedback yang cocok. {can.write && 'Klik “+ Feedback” untuk isi manual atau “Impor File” untuk unggah dari Excel / CSV / PDF.'}</Empty>}
        {del && <Confirm title={`Hapus feedback dari ${del.resellerName}?`} text="Feedback yang dihapus tidak bisa dikembalikan." yesLabel="Ya, hapus" onYes={remove} onNo={() => setDel(null)} />}
      </div>
      <Drawer open={!!panel} onClose={() => setPanel(null)}>
        {panel === 'import' ? <ImportPanel onCancel={() => setPanel(null)} onDone={(msg) => { setPanel(null); notify(msg); load() }} />
          : panel?.read ? <FeedbackRead f={panel.read} statusLabel={statusLabel} canEdit={can.write} onClose={() => setPanel(null)} onEdit={() => setPanel(panel.read)} onOpenReseller={() => { const id = panel.read.resellerId; setPanel(null); openDetail(id) }} />
          : panel ? <FeedbackForm key={panel === 'new' ? 'new' : panel.id} initial={panel === 'new' ? null : panel} meta={meta} resellers={resellers} opts={d} onCancel={() => setPanel(null)} onSaved={() => { setPanel(null); load() }} /> : null}
      </Drawer>
      {drawer}
    </>
  )
}
