// Laporan Feedback Reseller dalam bentuk PDF (A4 mendatar), dibuat langsung di browser.
const BRICK = [180, 47, 39], INK = [33, 33, 33], MUTED = [110, 104, 96], CREAM = [245, 240, 230]
// Font bawaan PDF tidak punya semua simbol → ganti dengan padanan sederhana supaya tidak jadi tanda aneh.
const clean = (v) => String(v ?? '').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[–—]/g, '-').replace(/…/g, '...').replace(/★/g, '*').replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, '')
const num = (n) => (n || 0).toLocaleString('id-ID')

export async function downloadFeedbackPDF({ rows, summary, company, periodLabel, filters, statusLabel, today, filename }) {
  const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')])
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth(), M = 12
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(...BRICK)
  doc.text('Laporan Feedback Reseller', M, 16)
  doc.setFontSize(10); doc.setTextColor(...INK)
  doc.text(clean(company || 'Cimol Bojot AA'), W - M, 13, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(...MUTED)
  doc.text(`Dicetak: ${today}`, W - M, 18, { align: 'right' })
  doc.text(clean(`Periode: ${periodLabel}${filters.length ? '  |  Filter: ' + filters.join(', ') : ''}`), M, 22)
  doc.setDrawColor(...BRICK); doc.setLineWidth(0.6); doc.line(M, 25, W - M, 25)

  // Ringkasan (mengikuti periode) — 4 kotak
  const avg = summary.avgRating ? summary.avgRating.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + ' / 5' : '-'
  const boxes = [['Total feedback', num(summary.total)], ['Rating rata-rata', avg], ['Rating rendah (1-2)', num(summary.low)], ['Belum selesai', num(summary.open)]]
  const bw = (W - 2 * M - 9) / 4
  boxes.forEach(([l, v], i) => {
    const x = M + i * (bw + 3)
    doc.setFillColor(...CREAM); doc.roundedRect(x, 29, bw, 16, 2, 2, 'F')
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...MUTED); doc.text(l, x + 4, 35)
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.setTextColor(...BRICK); doc.text(v, x + 4, 42)
  })
  const base = { theme: 'grid', margin: { left: M, right: M }, styles: { font: 'helvetica', fontSize: 8, cellPadding: 1.8, textColor: INK, lineColor: [216, 205, 184], lineWidth: 0.1, overflow: 'linebreak' },
    headStyles: { fillColor: BRICK, textColor: 255, fontStyle: 'bold' }, alternateRowStyles: { fillColor: [250, 247, 241] } }
  let y = 50
  if (summary.byCategory.length) {
    autoTable(doc, { ...base, startY: y, tableWidth: 120, head: [['Kategori', 'Jumlah', 'Rating rata-rata']],
      body: summary.byCategory.map(c => [clean(c.category), num(c.count), c.avg ? c.avg.toLocaleString('id-ID') + ' / 5' : '-']),
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' } } })
    y = doc.lastAutoTable.finalY + 6
  }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10); doc.setTextColor(...INK)
  doc.text(`Daftar feedback (${num(rows.length)})`, M, y + 1)
  autoTable(doc, { ...base, startY: y + 4, rowPageBreak: 'avoid',
    head: [['No', 'Tanggal', 'Reseller', 'Kategori', 'Rating', 'Feedback', 'Sumber', 'Status', 'Tindak lanjut']],
    body: rows.length ? rows.map((f, i) => [i + 1, f.date, clean(f.resellerName), clean(f.category), f.rating ? `${f.rating} / 5` : '-', clean(f.text), clean(f.source), clean(statusLabel(f.status)), clean(f.followUp) || '-'])
      : [[{ content: 'Tidak ada feedback pada periode / filter ini', colSpan: 9, styles: { halign: 'center', textColor: MUTED } }]],
    columnStyles: { 0: { cellWidth: 9, halign: 'right' }, 1: { cellWidth: 20 }, 2: { cellWidth: 36 }, 3: { cellWidth: 26 }, 4: { cellWidth: 14, halign: 'center' }, 5: { cellWidth: 'auto' }, 6: { cellWidth: 22 }, 7: { cellWidth: 24 }, 8: { cellWidth: 50 } } })
  const pages = doc.getNumberOfPages()
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(...MUTED)
    doc.text(`Halaman ${p} dari ${pages}`, W - M, doc.internal.pageSize.getHeight() - 6, { align: 'right' })
    doc.text('CRK Reseller Hub - Feedback Reseller', M, doc.internal.pageSize.getHeight() - 6)
  }
  doc.save(filename)
  return pages
}
