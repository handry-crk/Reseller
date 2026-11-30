import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import DateRange, { PRESETS, rangeLabel } from '../components/DateRange'
import { Bar, Delta, TierTag } from '../components/ui'
import { api, fmtN, fmtRp } from '../lib/api'
import { CountUp, Skeleton } from '../lib/motion'
import { useStore } from '../lib/store'

const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0)
const rpShort = (n) => n >= 1e9 ? 'Rp' + (n / 1e9).toLocaleString('id-ID', { maximumFractionDigits: 2 }) + ' M'
  : n >= 1e6 ? 'Rp' + (n / 1e6).toLocaleString('id-ID', { maximumFractionDigits: 1 }) + ' jt' : fmtRp(n)
const monthName = (k) => new Date(k + '-01T00:00:00').toLocaleDateString('id-ID', { month: 'short', year: '2-digit' })

/** Satu slide. Saat presentasi hanya slide aktif yang tampil; saat dicetak semua slide keluar, satu per halaman. */
function Slide({ n, total, active, showAll, title, kicker, children }) {
  return (
    <section data-testid={`slide-${n}`} aria-hidden={!active && !showAll}
      className={'meeting-slide bg-cream-light border border-line rounded-2xl shadow-sm p-6 md:p-10 flex-col ' + (active || showAll ? 'flex' : 'hidden print:flex') + (showAll ? ' mb-6' : ' min-h-[calc(100dvh-120px)]')}>
      <header className="flex items-end justify-between gap-4 border-b-2 border-brick pb-3 mb-6">
        <div><div className="text-[11px] font-bold uppercase tracking-[.14em] text-ink-3">{kicker}</div><h2 className="text-2xl md:text-4xl font-extrabold text-brick leading-tight">{title}</h2></div>
        <div className="text-xs text-ink-3 tabular-nums whitespace-nowrap">{n} / {total}</div>
      </header>
      <div className="flex-1 min-h-0">{children}</div>
    </section>
  )
}

const Big = ({ label, value, delta, note, sub }) => (
  <div className="bg-white border border-line rounded-xl p-4 md:p-5">
    <div className="text-xs md:text-sm font-bold text-ink-2">{label}</div>
    <div className="text-[clamp(1.35rem,3.2vw,2.6rem)] font-extrabold text-brick leading-none my-2 tabular-nums whitespace-nowrap"><CountUp value={value} /></div>
    {delta !== undefined && <div className="flex flex-wrap items-center gap-1.5"><Delta d={delta} /><span className="text-[11px] text-ink-3">{note}</span></div>}
    {sub && <div className="text-xs text-ink-2 mt-1">{sub}</div>}
  </div>
)

/** Grafik kolom sederhana (revenue per bulan). Bulan yang termasuk periode diberi warna penuh. */
function Columns({ data, isActive }) {
  const max = Math.max(1, ...data.map(d => d.revenue))
  return (
    <div className="flex items-end gap-1.5 md:gap-3 h-56 md:h-72" role="img" aria-label="Grafik revenue per bulan">
      {data.map(m => (
        <div key={m.month} className="flex-1 min-w-0 flex flex-col items-center justify-end h-full" title={`${monthName(m.month)}: ${fmtRp(m.revenue)}`}>
          <div className="text-[10px] md:text-xs font-bold tabular-nums mb-1 text-ink-2 whitespace-nowrap">{m.revenue ? rpShort(m.revenue).replace('Rp', '') : ''}</div>
          <div className={'w-full rounded-t-md bar-col ' + (isActive(m.month) ? 'bg-brick' : 'bg-brick-tint')} style={{ height: Math.max(m.revenue ? 2 : 0, (m.revenue / max) * 82) + '%' }} />
          <div className="text-[10px] md:text-xs text-ink-3 mt-1.5 whitespace-nowrap">{monthName(m.month)}</div>
        </div>
      ))}
    </div>
  )
}

function Notes({ range, canEdit }) {
  const { notify } = useStore()
  const [n, setN] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const q = `from=${range.from}&to=${range.to}`
  useEffect(() => { setN(null); setDirty(false); api('/api/meeting-notes?' + q).then(setN).catch(() => setN({ highlights: '', issues: '', decisions: '' })) }, [q])
  if (!n) return <div className="text-ink-3 text-sm">Memuat catatan…</div>
  const save = async () => {
    setBusy(true)
    try { setN(await api('/api/meeting-notes?' + q, { method: 'PUT', body: n })); setDirty(false); notify('Catatan meeting disimpan') }
    catch (e) { notify('Gagal: ' + e.message) } finally { setBusy(false) }
  }
  const F = [['highlights', 'Sorotan / pencapaian', 'Hal baik yang perlu diketahui direksi'], ['issues', 'Kendala / risiko', 'Yang menghambat dan butuh bantuan'], ['decisions', 'Keputusan & tindak lanjut', 'Siapa mengerjakan apa, kapan']]
  return (
    <div data-testid="meeting-notes">
      <div className="grid md:grid-cols-3 print:grid-cols-3 gap-4">
        {F.map(([k, label, ph]) => <div key={k} className="bg-white border border-line rounded-xl p-4">
          <label className="text-sm font-bold text-ink block mb-2" htmlFor={'mn-' + k}>{label}</label>
          {canEdit ? <textarea id={'mn-' + k} className="inp min-h-[180px] md:min-h-[260px] text-[14px] print:hidden" placeholder={ph} value={n[k]} maxLength={4000} onChange={e => { setN({ ...n, [k]: e.target.value }); setDirty(true) }} /> : null}
          <div className={'whitespace-pre-line text-[14px] min-h-[60px] ' + (canEdit ? 'hidden print:block' : '')}>{n[k] || <span className="text-ink-3">Belum diisi</span>}</div>
        </div>)}
      </div>
      <div className="flex flex-wrap items-center gap-3 mt-4 print:hidden">
        {canEdit && <button className="btn btn-primary" onClick={save} disabled={busy || !dirty}>{busy ? 'Menyimpan…' : dirty ? 'Simpan Catatan' : 'Tersimpan'}</button>}
        <span className="text-xs text-ink-3">{n.updatedAt ? `Terakhir disimpan ${new Date(n.updatedAt).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })} oleh ${n.updatedBy}` : 'Catatan disimpan per periode, jadi bisa dibuka lagi di meeting berikutnya.'}</span>
      </div>
    </div>
  )
}

export default function Meeting() {
  const { meta, can } = useStore()
  const [sp, setSp] = useSearchParams()
  const preset = PRESETS.some(x => x.id === sp.get('p')) && sp.get('p') !== 'all' ? sp.get('p') : 'month'
  const range = preset === 'custom' ? { preset, from: sp.get('from') || meta.today.slice(0, 8) + '01', to: sp.get('to') || meta.today }
    : (() => { const [from, to] = PRESETS.find(x => x.id === preset).range(meta.today); return { preset, from, to } })()
  const setRange = (v) => setSp({ p: v.preset, ...(v.preset === 'custom' ? { from: v.from, to: v.to } : {}) }, { replace: true })
  const [d, setD] = useState(null)
  const [err, setErr] = useState('')
  const [idx, setIdx] = useState(0)
  const [showAll, setShowAll] = useState(false)
  const [full, setFull] = useState(false)
  const root = useRef(null)
  const TOTAL = 7
  useEffect(() => {
    let alive = true
    const q = `from=${range.from}&to=${range.to}`
    Promise.all([api('/api/dashboard?' + q), api('/api/orders?' + q), api('/api/feedback?' + q)])
      .then(([dash, ord, fb]) => { if (alive) { setD({ dash, ord, fb, key: q }); setErr('') } }).catch(e => alive && setErr(e.message))
    return () => { alive = false }
  }, [range.from, range.to])
  const go = useCallback((n) => setIdx(i => Math.max(0, Math.min(TOTAL - 1, typeof n === 'function' ? n(i) : n))), [])
  useEffect(() => {
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return
      if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); go(i => i + 1) }
      else if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); go(i => i - 1) }
      else if (e.key === 'Home') go(0); else if (e.key === 'End') go(TOTAL - 1)
    }
    const onFs = () => setFull(!!document.fullscreenElement)
    window.addEventListener('keydown', onKey); document.addEventListener('fullscreenchange', onFs)
    return () => { window.removeEventListener('keydown', onKey); document.removeEventListener('fullscreenchange', onFs) }
  }, [go])
  const toggleFull = () => { try { document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen?.() } catch {} }

  const insights = useMemo(() => {
    if (!d) return []
    const { dash, ord, fb } = d
    const k = dash.kpi, c = dash.compare, out = []
    const dr = c?.delta.revenue
    if (!k.orders) out.push({ tone: 'warn', text: 'Belum ada pesanan reseller pada periode ini.' })
    else if (dr?.pct === null || dr?.pct === undefined) out.push({ tone: 'good', text: `Revenue ${fmtRp(k.revenue)} dari ${fmtN(k.orders)} pesanan (periode pembanding belum ada penjualan).` })
    else out.push({ tone: dr.pct >= 0 ? 'good' : 'bad', text: `Revenue ${dr.pct >= 0 ? 'naik' : 'turun'} ${Math.abs(dr.pct).toLocaleString('id-ID')}% (${dr.abs >= 0 ? '+' : '−'}${fmtRp(Math.abs(dr.abs))}) dibanding periode sebelumnya.` })
    const tp = ord.products[0]
    if (tp && ord.totals.packs) out.push({ tone: 'info', text: `Produk terlaris: ${tp.product} — ${fmtN(tp.packs)} pack (${pct(tp.packs, ord.totals.packs)}% dari total pack).` })
    const tr = dash.top[0]
    if (tr && k.revenue) { const top3 = dash.top.slice(0, 3).reduce((s, r) => s + r.totalRevenue, 0); out.push({ tone: pct(top3, k.revenue) >= 60 ? 'warn' : 'info', text: `3 reseller teratas menyumbang ${pct(top3, k.revenue)}% revenue; terbesar ${tr.name} (${fmtRp(tr.totalRevenue)}).` }) }
    out.push({ tone: k.newInPeriod ? 'good' : 'warn', text: `${fmtN(k.newInPeriod)} reseller baru pada periode ini; ${fmtN(k.buyersInPeriod)} reseller melakukan order. Repeat order rate ${k.buyers ? Math.round(k.repeatRate * 100) + '%' : '–'}.` })
    if (k.byStatus.Pasif + k.byStatus.Churn) out.push({ tone: 'warn', text: `${fmtN(k.byStatus.Pasif)} reseller pasif dan ${fmtN(k.byStatus.Churn)} churn perlu direaktivasi.` })
    const pending = (dash.orderCounts.to_ship || 0) + (dash.orderCounts.shipping || 0)
    if (pending) out.push({ tone: 'info', text: `${fmtN(pending)} pesanan periode ini belum selesai (${fmtN(dash.orderCounts.to_ship)} menunggu kirim, ${fmtN(dash.orderCounts.shipping)} dalam pengiriman).` })
    const fs = fb.summary
    if (fs.total) out.push({ tone: fs.avgRating && fs.avgRating < 3.5 ? 'bad' : 'info', text: `${fmtN(fs.total)} feedback masuk${fs.avgRating ? `, rating rata-rata ${fs.avgRating.toLocaleString('id-ID')} / 5` : ''}; ${fmtN(fs.low)} rating rendah, ${fmtN(fs.open)} belum selesai.` })
    if (k.openComplaints) out.push({ tone: 'bad', text: `${fmtN(k.openComplaints)} complaint masih open.` })
    return out
  }, [d])

  if (!d) return <div className="min-h-screen bg-cream p-6">{err ? <div className="note" role="alert">{err} <Link className="link" to="/">Kembali</Link></div> : <Skeleton label="Menyiapkan bahan meeting…" />}</div>
  const { dash, ord, fb } = d
  const k = dash.kpi, c = dash.compare, dl = c?.delta || {}
  const label = rangeLabel(range.from, range.to)
  const vs = c ? `vs ${rangeLabel(c.from, c.to)}` : ''
  const company = meta.settings.company?.name || 'Cimol Bojot AA'
  const inPeriod = (m) => m >= range.from.slice(0, 7) && m <= range.to.slice(0, 7)
  const prodMax = Math.max(1, ...ord.products.map(p => p.packs))
  const picMax = Math.max(1, ...dash.pics.map(p => p.revenue))
  const funnelMax = Math.max(1, k.total)
  const tierMax = Math.max(1, ...dash.tiers.map(t => t.count))
  const fs = fb.summary
  const catMax = Math.max(1, ...fs.byCategory.map(x => x.count))
  const lowFb = fb.feedback.filter(f => f.rating && f.rating <= 2).slice(0, 3)
  const todoCount = (kind) => dash.todo.filter(t => t.kind === kind).length
  const TONE = { good: 'border-green-700 text-green-800', bad: 'border-brick text-brick', warn: 'border-yellow-700 text-yellow-800', info: 'border-ink-3 text-ink-2' }
  const MARK = { good: '▲', bad: '▼', warn: '!', info: '•' }
  const slide = (n) => ({ n, total: TOTAL, active: idx === n - 1, showAll })
  return (
    <div ref={root} className="min-h-screen bg-cream print:bg-white text-ink overflow-y-auto" data-testid="meeting">
      <style>{`@media print { @page { size: A4 landscape; margin: 9mm } html, body { background: white !important } .meeting-slide { break-after: page; break-inside: avoid; border: 0 !important; box-shadow: none !important; background: white !important; min-height: 0 !important; margin: 0 !important; padding: 0 !important; zoom: 1.12 } .meeting-slide:last-of-type { break-after: auto } }
        @keyframes col-in { from { transform: scaleY(0) } to { transform: scaleY(1) } } .bar-col { transform-origin: bottom; animation: col-in .5s cubic-bezier(.2,.7,.2,1) both }`}</style>
      <div className="print:hidden sticky top-0 z-20 bg-cream/95 backdrop-blur border-b border-line px-3 md:px-6 py-2 flex flex-wrap items-center gap-2">
        <Link to="/" className="btn btn-ghost btn-sm">← Kembali</Link>
        <DateRange value={range} onChange={(v) => { setRange(v); go(0) }} today={meta.today} exclude={['all']} />
        <div className="flex items-center gap-1 ml-auto">
          <button className="btn btn-sm" onClick={() => go(i => i - 1)} disabled={showAll || idx === 0} aria-label="Slide sebelumnya">‹</button>
          <span className="text-xs tabular-nums w-12 text-center" data-testid="slide-pos">{showAll ? 'semua' : `${idx + 1} / ${TOTAL}`}</span>
          <button className="btn btn-sm" onClick={() => go(i => i + 1)} disabled={showAll || idx === TOTAL - 1} aria-label="Slide berikutnya">›</button>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => setShowAll(s => !s)}>{showAll ? 'Mode slide' : 'Lihat semua'}</button>
        <button className="btn btn-ghost btn-sm" onClick={toggleFull}>{full ? 'Keluar layar penuh' : 'Layar penuh'}</button>
        <button className="btn btn-primary btn-sm" onClick={() => window.print()}>Cetak / Simpan PDF</button>
      </div>
      <div className="max-w-[1280px] mx-auto p-3 md:p-6 print:p-0 print:max-w-none">
        <Slide {...slide(1)} kicker={`${company} · Performance Summary Reseller`} title="Ringkasan Periode">
          <div className="flex flex-wrap gap-2 mb-5"><span className="tag">Periode: {label}</span>{c && <span className="tag tag-muted">Pembanding: {rangeLabel(c.from, c.to)}</span>}<span className="tag tag-muted">Data per {dash.today}</span></div>
          <div className="grid grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-3 md:gap-4" data-testid="meeting-kpis">
            <Big label="Revenue" value={rpShort(k.revenue)} delta={dl.revenue} note={c && `${vs} (${rpShort(c.kpi.revenue)})`} sub={k.revenue >= 1e6 ? fmtRp(k.revenue) : undefined} />
            <Big label="Pesanan" value={fmtN(k.orders)} delta={dl.orders} note={c && `sebelumnya ${fmtN(c.kpi.orders)}`} sub={`AOV ${k.orders ? fmtRp(k.aov) : '–'}`} />
            <Big label="Pack Terjual" value={fmtN(k.packs)} delta={dl.packs} note={c && `sebelumnya ${fmtN(c.kpi.packs)}`} />
            <Big label="Reseller Order" value={fmtN(k.buyersInPeriod)} delta={dl.buyers} note={c && `sebelumnya ${fmtN(c.kpi.buyers)}`} sub={`${fmtN(k.newInPeriod)} reseller baru`} />
          </div>
          <h3 className="text-sm font-bold mt-6 mb-2">Sorotan otomatis</h3>
          <ul className="grid md:grid-cols-2 print:grid-cols-2 gap-2" data-testid="meeting-insights">
            {insights.map((x, i) => <li key={i} className={'bg-white border-l-4 rounded-r-lg px-3 py-2 text-[13.5px] md:text-[15px] flex gap-2 ' + TONE[x.tone]}><span aria-hidden="true" className="font-bold">{MARK[x.tone]}</span><span className="text-ink">{x.text}</span></li>)}
          </ul>
        </Slide>

        <Slide {...slide(2)} kicker="Penjualan" title="Tren Revenue">
          <div className="grid lg:grid-cols-[2fr_1fr] print:grid-cols-[2fr_1fr] gap-6">
            <div><div className="hint">Revenue reseller per bulan, 12 bulan terakhir. Warna penuh = bulan dalam periode ini.</div><Columns data={dash.monthly} isActive={inPeriod} /></div>
            <div className="flex flex-col gap-3">
              <Big label="Revenue periode" value={rpShort(k.revenue)} delta={dl.revenue} note={vs} sub={k.revenue >= 1e6 ? fmtRp(k.revenue) : undefined} />
              <Big label="Rata-rata nilai pesanan (AOV)" value={k.orders ? fmtRp(k.aov) : '–'} delta={dl.aov} note={c && `sebelumnya ${fmtRp(c.kpi.aov)}`} />
              <div className="bg-white border border-line rounded-xl p-4"><div className="text-xs font-bold text-ink-2 mb-2">Status pesanan periode ini</div>
                <div className="grid grid-cols-3 gap-2 text-center">{[['to_ship', 'To Ship'], ['shipping', 'Shipping'], ['completed', 'Completed']].map(([id, l]) => <div key={id}><div className="text-2xl font-extrabold text-brick tabular-nums">{fmtN(dash.orderCounts[id])}</div><div className="text-[11px] text-ink-3">{l}</div></div>)}</div></div>
            </div>
          </div>
        </Slide>

        <Slide {...slide(3)} kicker="Jaringan" title="Kondisi Reseller">
          <div className="grid grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-3 md:gap-4">
            <Big label="Total Reseller" value={fmtN(k.total)} sub={`${fmtN(k.newInPeriod)} baru di periode ini`} delta={dl.newResellers} note={c && `reseller baru ${vs}`} />
            <Big label="Aktif" value={fmtN(k.byStatus.Aktif)} sub={`${pct(k.byStatus.Aktif, k.total)}% dari total`} />
            <Big label="Pasif + Churn" value={fmtN(k.byStatus.Pasif + k.byStatus.Churn)} sub={`${fmtN(k.byStatus.Pasif)} pasif · ${fmtN(k.byStatus.Churn)} churn`} />
            <Big label="Repeat Order Rate" value={k.buyers ? Math.round(k.repeatRate * 100) + '%' : '–'} sub={`${fmtN(k.repeat)} dari ${fmtN(k.buyers)} pembeli`} />
          </div>
          <div className="grid lg:grid-cols-[2fr_1fr] print:grid-cols-[2fr_1fr] gap-6 mt-6">
            <div><h3 className="text-sm font-bold mb-2">Funnel alur reseller (kondisi hari ini)</h3><div className="flex flex-col gap-2">{dash.funnel.map(f => <Bar key={f.stage} label={f.label} value={f.count} max={funnelMax} extra={`${fmtN(f.count)} · ${pct(f.count, k.total)}%`} />)}</div></div>
            <div><h3 className="text-sm font-bold mb-2">Distribusi tier</h3><div className="flex flex-col gap-2">{dash.tiers.length ? dash.tiers.map(t => <Bar key={t.tier} label={t.tier} value={t.count} max={tierMax} />) : <div className="text-ink-3 text-sm">Tier belum diatur</div>}</div></div>
          </div>
        </Slide>

        <Slide {...slide(4)} kicker="Penjualan" title="Produk & Reseller Teratas">
          <div className="grid lg:grid-cols-2 print:grid-cols-2 gap-6">
            <div><h3 className="text-sm font-bold mb-2">Penjualan per produk (pack)</h3>
              <div className="flex flex-col gap-2" data-testid="meeting-products">{ord.products.length ? ord.products.slice(0, 8).map(p => <Bar key={p.product} label={p.product} value={p.packs} max={prodMax} extra={`${fmtN(p.packs)} · ${rpShort(p.revenue)}`} />) : <div className="text-ink-3 text-sm">Belum ada penjualan pada periode ini</div>}</div></div>
            <div><h3 className="text-sm font-bold mb-2">Top 5 reseller berdasarkan revenue</h3>
              {dash.top.length ? <table className="table" data-testid="meeting-top"><thead><tr><th>#</th><th>Reseller</th><th>Tier</th><th className="num">Order</th><th className="num">Revenue</th><th className="num">Porsi</th></tr></thead><tbody>
                {dash.top.slice(0, 5).map((r, i) => <tr key={r.id}><td>{i + 1}</td><td><b>{r.name}</b><br /><small className="text-ink-3">{r.area || '-'}</small></td><td><TierTag t={r.tier} /></td><td className="num">{fmtN(r.ordersCount)}</td><td className="num">{fmtRp(r.totalRevenue)}</td><td className="num">{pct(r.totalRevenue, k.revenue)}%</td></tr>)}
              </tbody></table> : <div className="text-ink-3 text-sm">Belum ada order pada periode ini</div>}</div>
          </div>
        </Slide>

        <Slide {...slide(5)} kicker="Tim & Operasional" title="Performa PIC & Pekerjaan Tertunda">
          <div className="grid lg:grid-cols-[3fr_2fr] print:grid-cols-[3fr_2fr] gap-6">
            <div><h3 className="text-sm font-bold mb-2">Revenue per PIC · {label}</h3>
              <div className="flex flex-col gap-2">{dash.pics.length ? dash.pics.slice().sort((a, b) => b.revenue - a.revenue).map(p => <Bar key={p.pic} label={p.pic} value={p.revenue} max={picMax} extra={`${rpShort(p.revenue)} · ${fmtN(p.orders)} order · ${fmtN(p.resellers)} reseller`} />) : <div className="text-ink-3 text-sm">Belum ada data</div>}</div></div>
            <div className="grid grid-cols-2 gap-3 content-start">
              <Big label="Follow-up jatuh tempo" value={fmtN(todoCount('followup'))} />
              <Big label="Reseller pasif" value={fmtN(todoCount('pasif'))} sub="perlu reaktivasi" />
              <Big label="Complaint open" value={fmtN(k.openComplaints)} />
              <Big label="Pesanan belum selesai" value={fmtN((dash.orderCounts.to_ship || 0) + (dash.orderCounts.shipping || 0))} sub="periode ini" />
            </div>
          </div>
        </Slide>

        <Slide {...slide(6)} kicker="Suara Reseller" title="Feedback Reseller">
          {fs.total ? <>
            <div className="grid grid-cols-2 lg:grid-cols-4 print:grid-cols-4 gap-3 md:gap-4">
              <Big label="Total feedback" value={fmtN(fs.total)} />
              <Big label="Rating rata-rata" value={fs.avgRating ? fs.avgRating.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + ' / 5' : '–'} sub={`${fmtN(fs.rated)} dengan rating`} />
              <Big label="Rating rendah (1–2)" value={fmtN(fs.low)} sub={`${fmtN(fs.high)} rating tinggi (4–5)`} />
              <Big label="Belum selesai" value={fmtN(fs.open)} />
            </div>
            <div className="grid lg:grid-cols-2 print:grid-cols-2 gap-6 mt-6">
              <div><h3 className="text-sm font-bold mb-2">Feedback per kategori</h3><div className="flex flex-col gap-2">{fs.byCategory.map(x => <Bar key={x.category} label={x.category} value={x.count} max={catMax} extra={`${fmtN(x.count)}${x.avg ? ' · ★ ' + x.avg.toLocaleString('id-ID') : ''}`} />)}</div></div>
              <div><h3 className="text-sm font-bold mb-2">Feedback rating rendah terbaru</h3>
                {lowFb.length ? <ul className="flex flex-col gap-2">{lowFb.map(f => <li key={f.id} className="bg-white border-l-4 border-brick rounded-r-lg px-3 py-2 text-[13.5px]"><b>{f.resellerName}</b> <span className="text-ink-3">· {f.category} · ★ {f.rating} · {f.date}</span><div className="line-clamp-2">{f.text}</div></li>)}</ul> : <div className="text-ink-3 text-sm">Tidak ada feedback rating rendah pada periode ini.</div>}</div>
            </div>
          </> : <div className="text-ink-3 text-[15px]">Belum ada feedback reseller pada periode ini. Feedback bisa diisi manual atau diimpor di menu Feedback Reseller.</div>}
        </Slide>

        <Slide {...slide(7)} kicker="Penutup" title="Catatan & Keputusan Meeting">
          <Notes range={range} canEdit={can.write} />
        </Slide>
        {!showAll && <div className="print:hidden flex justify-center gap-1.5 mt-3" role="tablist" aria-label="Pilih slide">
          {Array.from({ length: TOTAL }, (_, i) => <button key={i} role="tab" aria-selected={i === idx} aria-label={`Slide ${i + 1}`} onClick={() => go(i)} className={'h-2.5 rounded-full transition-all ' + (i === idx ? 'w-7 bg-brick' : 'w-2.5 bg-brick-tint hover:bg-brick')} />)}
        </div>}
        <div className="print:hidden text-center text-[11px] text-ink-3 mt-2">Tombol panah ← → di keyboard untuk pindah slide.</div>
      </div>
    </div>
  )
}
