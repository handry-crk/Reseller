// E2E menyeluruh CRK Reseller Hub.
// 1) Server bersih:  python scripts/dev_inmemory.py   (frontend sudah di-build ke backend/static)
// 2) Jalankan:       node e2e/full.e2e.cjs  [URL]     (default http://localhost:8000)
// Butuh playwright (npm i -g playwright && npx playwright install chromium).
const { chromium } = require('playwright')
const U = process.argv[2] || 'http://localhost:8000'
const results = []
let section = ''
const ok = (cond, msg, detail = '') => { results.push({ section, msg, pass: !!cond, detail }); console.log(`${cond ? '✓' : '✗'} [${section}] ${msg}${!cond && detail ? ' — ' + detail : ''}`) }
const sec = (s) => { section = s; console.log('\n== ' + s) }
const rp = (n) => 'Rp' + n.toLocaleString('id-ID')
const errors = []

async function api(path, { method = 'GET', body, token } = {}) {
  const r = await fetch(U + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined })
  let data = null; try { data = await r.json() } catch {}
  return { status: r.status, data }
}
async function newPage(b, vp = { width: 1400, height: 950 }) {
  const ctx = await b.newContext({ viewport: vp, reducedMotion: 'reduce' })
  const p = await ctx.newPage()
  p.on('pageerror', e => errors.push(`[${section}] PAGE: ${e.message}`))
  p.on('console', m => { if (m.type() === 'error' && !/401|403|409|422|Failed to load resource/.test(m.text())) errors.push(`[${section}] CONSOLE: ${m.text()}`) })
  return p
}
async function login(p, email, pw) {
  await p.goto(U); await p.fill('input[type=email]', email); await p.fill('input[type=password]', pw); await p.click('button:has-text("Masuk")')
  await p.waitForSelector('text=Reseller Dashboard', { timeout: 8000 })
  ;(popLog[email] = popLog[email] || []).push(await readNew(p))
}
// Pop-up "Yang baru" WAJIB muncul setelah masuk selama ada pembaruan yang belum dibaca. Tes menunggunya,
// mencatat muncul/tidaknya, lalu menutupnya seperti pengguna: klik "Sudah dibaca".
const popLog = {}
async function readNew(p) {
  const pop = p.locator('.crkn-popup')
  if (!(await pop.waitFor({ state: 'visible', timeout: 3000 }).then(() => true).catch(() => false))) return null
  const info = { title: await pop.locator('h2').first().textContent(), items: await pop.locator('.crkn-scroll h3').count() }
  await pop.locator('button:has-text("Sudah dibaca")').click()
  await p.locator('.crkn-ov').waitFor({ state: 'detached', timeout: 4000 })
  return info
}
const drawer = (p) => p.locator('div.fixed.top-0.right-0:not(.translate-x-full)')
const nav = async (p, label) => { await p.click(`nav a:has-text("${label}")`); await p.waitForTimeout(400) }
const toast = async (p) => { await p.waitForTimeout(250); return (await p.locator('[data-testid=toast]').textContent()) || '' }

;(async () => {
  const b = await chromium.launch()
  const adm = await api('/api/auth/login', { method: 'POST', body: { email: 'admin@crk.local', password: 'admin123' } })
  const T = adm.data?.token
  const meta = (await api('/api/meta', { token: T })).data
  const today = meta.today
  const daysAgo = (n) => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10) }
  const daysAhead = (n) => daysAgo(-n)

  // ================= 1. AUTH & PENDAFTARAN =================
  sec('Auth & Pendaftaran')
  const p = await newPage(b)
  await p.goto(U)
  await p.fill('input[type=email]', 'admin@crk.local'); await p.fill('input[type=password]', 'salah'); await p.click('button:has-text("Masuk")')
  await p.waitForTimeout(500)
  ok((await p.locator('.note').textContent()).includes('salah'), 'login sandi salah ditolak dengan pesan jelas')
  ok((await api('/api/resellers')).status === 401, 'API tanpa token ditolak 401')
  ok((await api('/api/resellers', { token: 'abc.def.ghi' })).status === 401, 'token palsu ditolak 401')
  await p.click('button:has-text("Daftar member baru")')
  ok(p.url().endsWith('/daftar'), 'tautan daftar membuka /daftar')
  const reg = async (name, email, pw, pw2 = pw) => {
    await p.fill('form input >> nth=0', name); await p.fill('form input[type=email]', email)
    await p.fill('form input[type=password] >> nth=0', pw); await p.fill('form input[type=password] >> nth=1', pw2)
    await p.click('button:has-text("Daftar")'); await p.waitForTimeout(500)
    return (await p.locator('.note').first().textContent().catch(() => '')) || ''
  }
  ok((await reg('Andi CS', 'andi@gmail.com', 'andi12345')).includes('email perusahaan'), 'daftar email gmail ditolak')
  ok((await reg('Andi CS', 'andi@citarasakuliner.com', 'pendek')).includes('minimal 8'), 'sandi < 8 karakter ditolak')
  ok((await reg('Andi CS', 'andi@citarasakuliner.com', 'andi12345', 'beda1234')).includes('tidak sama'), 'konfirmasi sandi berbeda ditolak')
  ok((await reg('Andi CS', 'andi@citarasakuliner.com', 'andi12345')).includes('Pendaftaran terkirim'), 'daftar email perusahaan berhasil')
  ok((await api('/api/auth/register', { method: 'POST', body: { name: 'Andi', email: 'ANDI@citarasakuliner.com', password: 'andi12345' } })).status === 409, 'daftar ulang email sama (beda huruf besar) ditolak 409')
  for (const bad of ['eve@citarasakuliner.com.evil.io', 'eve@citarasakuliner.evil.io', 'eve@citarasakuliner-id.com', 'eve@xcitarasakuliner.com', 'eve@citarasakuliner.c0m'])
    ok((await api('/api/auth/register', { method: 'POST', body: { name: 'Eve', email: bad, password: 'eve123456' } })).status === 422, 'domain tiruan ditolak: ' + bad)
  for (const [n, e, pw] of [['Gina Gudang', 'gina@citarasakuliner.co.id', 'gina12345'], ['Vino Viewer', 'vino@citarasakuliner.id', 'vino12345']])
    await api('/api/auth/register', { method: 'POST', body: { name: n, email: e, password: pw } })
  const pend = await api('/api/auth/login', { method: 'POST', body: { email: 'andi@citarasakuliner.com', password: 'andi12345' } })
  ok(pend.status === 401 && pend.data.detail.includes('persetujuan'), 'akun pending tidak bisa login')
  ok((await api('/api/meta', { token: T })).data.pendingUsers === 3, 'admin melihat 3 pendaftar pending')

  // approve lewat UI
  const a = await newPage(b)
  await login(a, 'admin@crk.local', 'admin123')
  ok((await a.locator('nav a:has-text("Pengaturan") span').textContent()) === '3', 'badge Pengaturan menampilkan 3')
  await nav(a, 'Pengaturan'); await a.waitForSelector('text=Menunggu persetujuan')
  const approve = async (email, role) => {
    const row = a.locator('div.bg-white', { hasText: email })
    await row.locator('select').selectOption(role); await row.locator('button:has-text("Setujui")').click(); await a.waitForTimeout(700)
  }
  await approve('andi@citarasakuliner.com', 'cs'); await approve('gina@citarasakuliner.co.id', 'gudang'); await approve('vino@citarasakuliner.id', 'viewer')
  ok((await a.locator('text=Menunggu persetujuan').count()) === 0, 'semua pendaftar disetujui, panel hilang')
  const tok = async (e, pw) => (await api('/api/auth/login', { method: 'POST', body: { email: e, password: pw } })).data?.token
  const TCS = await tok('andi@citarasakuliner.com', 'andi12345'), TGD = await tok('gina@citarasakuliner.co.id', 'gina12345'), TVW = await tok('vino@citarasakuliner.id', 'vino12345')
  ok(TCS && TGD && TVW, 'ketiga akun bisa login setelah disetujui')
  ok((await api('/api/users', { method: 'POST', token: T, body: { email: 'luar@yahoo.com', name: 'Luar', role: 'cs', password: 'abcdef12' } })).status === 422, 'admin tidak bisa membuat user domain luar')

  // ================= 2. HAK AKSES ROLE =================
  sec('Hak akses role')
  const r403 = async (path, method, token, body) => (await api(path, { method, token, body })).status
  ok(await r403('/api/resellers', 'POST', TVW, { name: 'X' }) === 403, 'Viewer tidak bisa membuat reseller')
  ok(await r403('/api/resellers', 'POST', TGD, { name: 'X' }) === 403, 'Gudang tidak bisa membuat reseller')
  ok(await r403('/api/cms', 'PUT', TCS, meta.cms) === 403, 'CS tidak bisa mengubah CMS')
  ok(await r403('/api/settings', 'PUT', TCS, { pic: [], channel: [], area: [] }) === 403, 'CS tidak bisa mengubah Pengaturan')
  ok(await r403('/api/users', 'GET', TCS) === 403, 'CS tidak bisa melihat daftar user')
  ok(await r403('/api/admin/seed', 'POST', TCS) === 403, 'CS tidak bisa isi data contoh')
  const vw = await newPage(b); await login(vw, 'vino@citarasakuliner.id', 'vino12345')
  ok((await vw.locator('button:has-text("+ Reseller Baru")').count()) === 0, 'Viewer: tombol + Reseller Baru tidak tampil')
  await nav(vw, 'Pesanan'); ok((await vw.locator('button:has-text("+ Pesanan Baru")').count()) === 0 && (await vw.locator('table select').count()) === 0, 'Viewer: tidak ada tombol pesanan / dropdown status')
  await nav(vw, 'CMS'); ok((await vw.locator('button:has-text("Simpan Konten")').count()) === 0, 'Viewer: CMS hanya-baca')
  await nav(vw, 'Pengaturan'); ok((await vw.locator('h3:has-text("Pengguna")').count()) === 0 && (await vw.locator('button:has-text("Simpan")').count()) === 1, 'Viewer: tidak melihat manajemen user (hanya ganti sandi)')

  // ================= 3. RESELLER CRUD =================
  sec('Reseller: buat, edit, duplikat')
  await nav(a, 'Data Reseller')
  const createRes = async (name, phone) => {
    await a.click('button:has-text("+ Reseller Baru")'); const d = drawer(a)
    await d.locator('form input.inp >> nth=0').fill(name); await d.locator('form input.inp >> nth=1').fill(phone)
    await d.locator('form button:has-text("Simpan")').dblclick(); await a.waitForTimeout(900)
  }
  await createRes('Toko Uji Satu', '0812-1111-2222')
  ok((await drawer(a).locator('h2').textContent()) === 'Toko Uji Satu', 'reseller baru tersimpan, detail terbuka')
  ok((await drawer(a).textContent()).includes('081211112222'), 'nomor WA dinormalisasi (tanpa tanda hubung)')
  await a.click('button[aria-label=Tutup]'); await a.waitForTimeout(300)
  ok((await a.locator('td', { hasText: 'Toko Uji Satu' }).count()) === 1, 'klik ganda Simpan tidak membuat data dobel')
  await createRes('toko uji satu', '081211112222')
  ok((await toast(a)).includes('sudah ada'), 'nama + WA sama ditolak (beda huruf besar)')
  await a.click('button[aria-label=Tutup]').catch(() => {})
  const R1 = (await api('/api/resellers', { token: T })).data.find(r => r.name === 'Toko Uji Satu')
  ok(R1 && R1.status === 'Lead' && R1.stage === 'lead' && R1.tier === '', 'reseller baru: status Lead, tahap Leads, tier kosong')

  // ================= 4. ALUR TAHAP OTOMATIS =================
  sec('Alur tahap otomatis')
  const ord = (rid, items, extra = {}, token = T) => api('/api/activities', { method: 'POST', token, body: { resellerId: rid, type: 'order', items, ...extra } })
  const get = async (rid) => (await api('/api/resellers/' + rid, { token: T })).data
  const o1 = await ord(R1.id, [{ product: 'Mozza Balado', qty: 12, price: 23800 }], { date: daysAgo(3) }, TCS)
  let r = await get(R1.id)
  ok(o1.status === 200 && r.stage === 'order1', 'order pertama (oleh CS) → tahap Pembelian Minimal Order')
  ok(r.nextFollowUp === daysAhead(11), `follow-up = tanggal order + 14 hari (${daysAhead(11)})`, r.nextFollowUp)
  ok(r.status === 'Aktif' && r.ordersCount === 1 && r.totalPacks === 12 && r.totalRevenue === 285600, 'status Aktif, 12 pack, Rp285.600')
  ok(r.tier === 'Bronze' && r.packsLast30 === 12, 'tier otomatis Bronze (12 pack/30 hari)')
  await api('/api/activities', { method: 'POST', token: TCS, body: { resellerId: R1.id, type: 'followup', note: 'WA, belum restock', nextFollowUp: daysAhead(5) } })
  r = await get(R1.id)
  ok(r.stage === 'reaktivasi' && r.nextFollowUp === daysAhead(5), 'follow-up tanpa repeat → Reaktivasi, jadwal FU baru tersimpan')
  const o2 = await ord(R1.id, [{ product: 'Mozza BBQ', qty: 25, price: 23800 }], {}, TCS)
  r = await get(R1.id)
  ok(r.stage === 'repeat' && r.nextFollowUp === '' && r.isRepeat, 'order ke-2 dari Reaktivasi → Repeat Order, FU dikosongkan')
  ok(r.tier === 'Silver' && r.packsLast30 === 37, 'tier naik ke Silver (37 pack/30 hari)')
  await api('/api/activities', { method: 'POST', token: TCS, body: { resellerId: R1.id, type: 'education', note: 'Katalog' } })
  ok((await get(R1.id)).stage === 'education', 'edukasi di tahap Repeat → Product Education')
  // hapus order ke-2 → tahap mundur
  const del = await api('/api/activities/' + o2.data.activity.id, { method: 'DELETE', token: TCS })
  ok(del.status === 403, 'CS tidak boleh menghapus pesanan')
  await api('/api/activities/' + o2.data.activity.id, { method: 'DELETE', token: T })
  r = await get(R1.id)
  ok(r.ordersCount === 1 && r.totalRevenue === 285600, 'hapus order (admin): total kembali Rp285.600')
  ok(r.stage === 'education', 'tahap Product Education tidak ikut mundur (sudah lewat edukasi; hanya repeat→order1 yang dikoreksi)', r.stage)
  const stg = r.activities.find(x => x.type === 'stage')
  ok((await api('/api/activities/' + stg.id, { method: 'DELETE', token: T })).status === 403, 'riwayat tahap tidak bisa dihapus')
  ok((await ord(R1.id, [{ product: 'Mozza BBQ', qty: 1, price: 1 }], { date: daysAhead(2) })).status === 422, 'tanggal pesanan masa depan ditolak')
  // reseller historis
  const R2 = (await api('/api/resellers', { method: 'POST', token: T, body: { name: 'Toko Lama', phone: '0899' } })).data
  await ord(R2.id, [{ product: 'Mozza Asin Pedas', qty: 30, price: 23800 }], { date: daysAgo(40) })
  r = await get(R2.id)
  ok(r.status === 'Pasif' && r.nextFollowUp === '' && r.tier === '', 'order historis 40 hari lalu: Pasif, tanpa FU otomatis, tanpa tier')
  ok(r.needsAction, 'reseller Pasif masuk daftar Perlu Tindakan')
  await ord(R2.id, [{ product: 'Mozza Asin Pedas', qty: 5, price: 23800 }], { date: daysAgo(100) })
  r = await get(R2.id)
  ok(r.lastOrderDate === daysAgo(40) && r.status === 'Pasif', 'order lebih lama tidak menggeser tanggal order terakhir')

  // ================= 5. PIPELINE & RIWAYAT =================
  sec('Pipeline & riwayat')
  await nav(a, 'Pipeline')
  const card = a.locator('[draggable=true]', { hasText: 'Toko Lama' })
  const target = a.locator('div.rounded-lg', { hasText: 'Tier List' }).filter({ has: a.locator('h5') }).first()
  await card.dragTo(target); await a.waitForTimeout(900)
  ok((await get(R2.id)).stage === 'tier', 'drag kartu ke kolom Tier List memindahkan tahap')
  await a.click('button:has-text("Riwayat Pipeline")'); await a.waitForTimeout(600)
  const hist = await a.locator('table').textContent()
  ok(hist.includes('Toko Lama') && hist.includes('Tier List') && hist.includes('manual'), 'Riwayat Pipeline mencatat perpindahan manual')
  ok(hist.includes('Toko Uji Satu') && hist.includes('otomatis'), 'Riwayat Pipeline mencatat perpindahan otomatis')
  const h = (await api('/api/stage-history?month=' + today.slice(0, 7), { token: T })).data
  ok(h.rows.every(x => x.toLabel), 'setiap baris riwayat punya tahap tujuan')
  await api(`/api/resellers/${R2.id}/stage`, { method: 'POST', token: T, body: { stage: 'tier' } })
  ok((await api('/api/stage-history', { token: T })).data.rows.filter(x => x.resellerId === R2.id && x.toStage === 'tier').length === 1, 'pindah ke tahap yang sama tidak menambah riwayat')

  // ================= 6. PESANAN =================
  sec('Pesanan per produk')
  await a.click('button:has-text("Papan")')
  await nav(a, 'Pesanan'); await a.click('button:has-text("+ Pesanan Baru")')
  const d = drawer(a)
  await d.locator('select[aria-label="Reseller"]').selectOption(R1.id)
  await d.locator('input[aria-label="Jumlah pack"]').nth(0).fill('15')
  await d.locator('button:has-text("+ Tambah produk")').click()
  await d.locator('select[aria-label="Nama produk"]').nth(1).selectOption('Mozza Jagung Bakar')
  await d.locator('input[aria-label="Jumlah pack"]').nth(1).fill('7')
  await d.locator('input[aria-label="Harga per pack"]').nth(1).fill('21000')
  ok((await d.locator('[data-testid=total-qty]').textContent()) === '22 pack' && (await d.locator('[data-testid=total-amount]').textContent()) === rp(15 * 23800 + 7 * 21000), 'total 22 pack, ' + rp(15 * 23800 + 7 * 21000))
  await d.locator('select').filter({ hasText: 'To Ship' }).selectOption('completed')
  await d.locator('input[type=date]').nth(1).fill(daysAgo(5))
  await d.locator('input[type=date]').nth(0).fill(today)
  await d.locator('button:has-text("Simpan Pesanan")').click(); await a.waitForTimeout(500)
  ok((await d.locator('.note').last().textContent()).includes('sebelum tanggal pesanan'), 'tanggal diterima sebelum tanggal pesanan ditolak')
  await d.locator('input[type=date]').nth(1).fill(today)
  // pengaman harga: baris kedua Rp21.000 (katalog Rp23.800) = potongan 3,74% > batas 2% → Admin wajib isi alasan
  const pcTxt = await d.locator('[data-testid=price-check]').textContent()
  ok(pcTxt.includes('Potongan 3,74% dari harga katalog') && pcTxt.includes(rp(19600)) && (await d.locator('#price-reason').count()) === 1, 'form menampilkan potongan 3,74% (Rp19.600) dan meminta alasan harga khusus')
  await d.locator('button:has-text("Simpan Pesanan")').click(); await a.waitForTimeout(400)
  ok((await d.locator('.note').last().textContent()).includes('alasan harga khusus') && (await d.locator('[data-testid=order-saved]').count()) === 0, 'Admin tanpa alasan → tidak tersimpan')
  await d.locator('#price-reason').fill('Harga coba varian baru, disetujui manajemen')
  await d.locator('button:has-text("Simpan Pesanan")').click(); await a.waitForTimeout(1000)
  ok((await d.locator('[data-testid=order-saved]').count()) === 1, 'setelah simpan muncul langkah upload bukti transfer')
  await d.locator('button:has-text("Selesai")').click(); await a.waitForTimeout(400)
  const orders = (await api('/api/orders?month=' + today.slice(0, 7), { token: T })).data
  const newest = orders.orders.find(o => o.resellerName === 'Toko Uji Satu' && o.qty === 22)
  ok(newest && newest.amount === 504000 && newest.status === 'completed' && newest.receivedDate === today, 'pesanan tersimpan: Rp504.000, Completed, diterima hari ini')
  ok(newest.specialPrice && newest.specialPrice.pct === 3.74 && newest.specialPrice.by === 'Admin CRK' && newest.specialPrice.reason.startsWith('Harga coba'), 'pesanan ditandai Harga khusus 3,74% atas nama Admin + alasan')
  const spTag = a.locator('tr', { hasText: newest.invoiceNo }).locator('[data-testid=special-price]')
  ok((await spTag.textContent()) === 'Harga khusus −3,74%' && (await spTag.getAttribute('title')).includes('Harga coba'), 'tabel Pesanan: label "Harga khusus −3,74%" dengan alasan')
  ok(/^INV-\d{6}-\d{4}$/.test(newest?.invoiceNo || ''), 'nomor invoice format INV-YYYYMM-NNNN')
  const invNos = orders.orders.map(o => o.invoiceNo)
  ok(new Set(invNos).size === invNos.length, 'nomor invoice unik')
  ok(orders.totals.revenue === orders.orders.reduce((s, o) => s + o.amount, 0), 'total revenue bulan = jumlah semua pesanan')
  ok(orders.products.reduce((s, p) => s + p.packs, 0) === orders.totals.packs, 'ringkasan per produk menjumlah ke total pack')
  // status via gudang (UI)
  const g = await newPage(b); await login(g, 'gina@citarasakuliner.co.id', 'gina12345')
  await nav(g, 'Pesanan')
  ok((await g.locator('button:has-text("+ Pesanan Baru")').count()) === 0, 'Gudang tidak bisa membuat pesanan')
  const gRow = g.locator('tr', { hasText: 'Toko Uji Satu' }).filter({ hasText: rp(285600) })
  await gRow.locator('select').selectOption('shipping'); await g.waitForTimeout(900)
  let oo = (await api('/api/orders', { token: T })).data.orders.find(o => o.id === o1.data.activity.id)
  ok(oo.status === 'shipping', 'Gudang ubah status To Ship → Shipping')
  await g.locator('tr', { hasText: 'Toko Uji Satu' }).filter({ hasText: rp(285600) }).locator('select').selectOption('completed'); await g.waitForTimeout(900)
  oo = (await api('/api/orders', { token: T })).data.orders.find(o => o.id === o1.data.activity.id)
  ok(oo.status === 'completed' && oo.receivedDate === today, 'Completed mengisi tanggal diterima otomatis')
  ok((await g.locator('tr', { hasText: 'Toko Uji Satu' }).filter({ hasText: rp(285600) }).locator('input[type=date]').inputValue()) === today, 'kolom tanggal diterima di tabel ikut terbarui')
  await api('/api/activities/' + o1.data.activity.id, { method: 'PUT', token: TGD, body: { status: 'to_ship' } })
  oo = (await api('/api/orders', { token: T })).data.orders.find(o => o.id === o1.data.activity.id)
  ok(oo.receivedDate === '', 'status mundur dari Completed mengosongkan tanggal diterima')
  const tamper = await api('/api/activities/' + o1.data.activity.id, { method: 'PUT', token: TGD, body: { items: [{ product: 'Mozza Balado', qty: 1, price: 1 }], amount: 1 } })
  ok(tamper.data.amount === 285600, 'Gudang tidak bisa mengubah isi/total pesanan')
  ok((await api('/api/activities/' + o1.data.activity.id, { method: 'PUT', token: T, body: { date: daysAgo(40) } })).status === 422 || daysAgo(40).slice(0, 7) === daysAgo(3).slice(0, 7), 'tanggal pesanan tidak bisa pindah bulan setelah invoice terbit')
  // invoice
  await a.goto(U + '/invoice/' + newest.id); await a.waitForSelector('text=INVOICE')
  ok((await a.locator('text=Pembayaran dapat melalui :').count()) === 1 && (await a.locator('[data-testid=invoice-bank]').textContent()) === 'BCA 7773067688 an. PT. Citarasa Kuliner Indonesia', 'invoice: rekening pembayaran BCA tampil')
  ok((await a.locator('[data-testid=invoice-by]').textContent()) === 'Invoice dibuat oleh: Muhammad Ilham - Channel Development', 'invoice: dibuat oleh Muhammad Ilham - Channel Development')
  const inv = await a.locator('table.w-full').textContent()
  ok(inv.includes('Mozza Balado') && inv.includes(rp(357000)) && inv.includes('Mozza Jagung Bakar') && inv.includes(rp(147000)) && inv.includes('22 pack') && inv.includes(rp(504000)), 'invoice: 2 baris produk, 22 pack, Rp504.000')
  ok((await a.locator('text=Tanggal diterima').locator('..').textContent()).length > 0, 'invoice menampilkan tanggal diterima')
  await a.click('a:has-text("Kembali")'); await a.waitForSelector('text=Pesanan Reseller')

  // ================= 6b. ONGKIR, DISKON, BUKTI TRANSFER =================
  sec('Ongkir, diskon & bukti transfer')
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  const cs = await newPage(b); await login(cs, 'andi@citarasakuliner.com', 'andi12345')
  await nav(cs, 'Pesanan'); await cs.click('button:has-text("+ Pesanan Baru")')
  const dc = drawer(cs)
  await dc.locator('select[aria-label="Reseller"]').selectOption(R1.id)
  await dc.locator('input[aria-label="Jumlah pack"]').nth(0).fill('10')
  await dc.locator('input[aria-label="Diskon"]').fill('300000')
  ok((await dc.locator('[data-testid=money-error]').textContent()).includes('melebihi subtotal'), 'diskon > subtotal langsung diberi peringatan')
  ok(await dc.locator('button:has-text("Simpan Pesanan")').isDisabled() && (await dc.locator('[data-testid=order-saved]').count()) === 0, 'pesanan dengan diskon tidak valid tidak bisa disimpan')
  // pengaman harga untuk CS: diskon Rp18.000 dari Rp238.000 = 7,56% > 2% → tidak bisa disimpan CS
  await dc.locator('input[aria-label="Diskon"]').fill('18000')
  const csPc = await dc.locator('[data-testid=price-check]').textContent()
  ok(csPc.includes('Potongan 7,56%') && csPc.includes('harus disimpan oleh Admin atau CRM') && (await dc.locator('#price-reason').count()) === 0 && await dc.locator('button:has-text("Simpan Pesanan")').isDisabled(), 'CS: potongan 7,56% → peringatan, tombol Simpan nonaktif, tanpa kolom alasan')
  const csTry = await api('/api/activities', { method: 'POST', token: TCS, body: { resellerId: R1.id, type: 'order', items: [{ product: 'Mozza Balado', qty: 10, price: 23800 }], discount: 18000, priceReason: 'coba akali' } })
  const csZero = await api('/api/activities', { method: 'POST', token: TCS, body: { resellerId: R1.id, type: 'order', items: [{ product: 'Mozza Balado', qty: 10, price: 0 }] } })
  ok(csTry.status === 403 && csZero.status === 403 && csTry.data.detail.includes('Admin atau CRM'), 'server juga menolak CS: diskon di atas batas & harga Rp0 → 403')
  await dc.locator('input[aria-label="Harga per pack"]').nth(0).fill('23000'); await dc.locator('input[aria-label="Diskon"]').fill('0')
  ok(await dc.locator('button:has-text("Simpan Pesanan")').isDisabled(), 'CS: menurunkan harga per pack (Rp23.000) juga terkunci')
  await dc.locator('input[aria-label="Harga per pack"]').nth(0).fill('23800')
  await dc.locator('input[aria-label="Diskon"]').fill('4000'); await dc.locator('input[aria-label="Ongkir"]').fill('25000')
  ok((await dc.locator('[data-testid=price-check]').textContent()).includes('Masih dalam batas 2%') && !(await dc.locator('button:has-text("Simpan Pesanan")').isDisabled()), 'CS: diskon Rp4.000 (1,68%) masih dalam batas → boleh disimpan')
  ok((await dc.locator('[data-testid=subtotal-products]').textContent()) === rp(238000) && (await dc.locator('[data-testid=discount-line]').textContent()) === '−' + rp(4000) && (await dc.locator('[data-testid=shipping-line]').textContent()) === '+' + rp(25000), 'ringkasan: subtotal Rp238.000, diskon −Rp4.000, ongkir +Rp25.000')
  ok((await dc.locator('[data-testid=total-amount]').textContent()) === rp(259000), 'total dibayar = 238.000 − 4.000 + 25.000 = Rp259.000')
  const revBefore = (await api('/api/orders?month=' + today.slice(0, 7), { token: T })).data.totals.revenue
  await dc.locator('button:has-text("Simpan Pesanan")').click(); await cs.waitForSelector('[data-testid=order-saved]')
  ok((await dc.textContent()).includes(rp(259000)) && (await dc.textContent()).includes('termasuk ongkir ' + rp(25000)), 'konfirmasi simpan menampilkan total & ongkir')
  await dc.locator('input[aria-label="Pilih file bukti transfer"]').setInputFiles({ name: 'transfer-bca.png', mimeType: 'image/png', buffer: PNG })
  await cs.waitForSelector('text=Sudah diupload', { timeout: 8000 })
  ok((await dc.locator('button:has-text("Selesai")').textContent()).trim() === 'Selesai', 'setelah upload, tombol berubah menjadi Selesai')
  await dc.locator('button:has-text("Selesai")').click(); await cs.waitForTimeout(600)
  const ordTF = (await api('/api/orders?month=' + today.slice(0, 7), { token: T })).data
  const tf = ordTF.orders.find(o => o.totalPaid === 259000)
  ok(tf && tf.amount === 234000 && tf.shippingFee === 25000 && tf.discount === 4000, 'tersimpan: revenue Rp234.000, ongkir Rp25.000, diskon Rp4.000')
  ok(ordTF.totals.revenue - revBefore === 234000, 'revenue bulan bertambah Rp234.000 (ongkir tidak dihitung revenue)')
  ok(tf.paymentProof && tf.paymentProof.mime === 'image/jpeg' && tf.paymentProof.uploadedBy === 'Andi CS', 'bukti transfer tersimpan (foto dikonversi ke JPEG) atas nama CS')
  const proofRes = await fetch(U + '/api/activities/' + tf.id + '/proof', { headers: { Authorization: 'Bearer ' + TVW } })
  ok(proofRes.status === 200 && (await proofRes.arrayBuffer()).byteLength > 100, 'file bukti bisa diambil oleh user yang login')
  ok((await fetch(U + '/api/activities/' + tf.id + '/proof')).status === 401, 'file bukti tidak bisa diakses tanpa login')
  const row = cs.locator('tr', { hasText: tf.invoiceNo })
  ok((await row.locator('[data-testid=proof-cell]').textContent()).includes('✓ ada'), 'tabel Pesanan: kolom Bukti TF = ✓ ada')
  ok((await row.textContent()).includes(rp(259000)) && (await row.textContent()).includes('ongkir ' + rp(25000)), 'tabel Pesanan: Dibayar Rp259.000 dengan rincian ongkir')
  await row.locator('button:has-text("Lihat bukti")').click(); await cs.waitForSelector('img[alt="Bukti transfer"]')
  ok(await cs.locator('img[alt="Bukti transfer"]').evaluate(i => i.complete && i.naturalWidth > 0), 'pratinjau bukti transfer tampil')
  await cs.click('button:has-text("Tutup")')
  const noProof = cs.locator('tr').filter({ has: cs.locator('button:has-text("Upload bukti transfer")') }).first()
  await noProof.locator('input[aria-label="Pilih file bukti transfer"]').setInputFiles({ name: 'catatan.txt', mimeType: 'text/plain', buffer: Buffer.from('bukan gambar') })
  await cs.waitForTimeout(500)
  ok((await noProof.textContent()).includes('Format harus'), 'upload file bukan gambar/PDF ditolak')
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(3 * 1024 * 1024, 48)])
  await noProof.locator('input[aria-label="Pilih file bukti transfer"]').setInputFiles({ name: 'besar.pdf', mimeType: 'application/pdf', buffer: pdf })
  await cs.waitForTimeout(500)
  ok((await noProof.textContent()).includes('maksimal 2 MB'), 'PDF > 2 MB ditolak')
  await cs.goto(U + '/invoice/' + tf.id); await cs.waitForSelector('text=INVOICE')
  const invTxt = await cs.locator('body').textContent()
  ok(invTxt.includes('Subtotal produk') && invTxt.includes('−' + rp(4000)) && invTxt.includes('Ongkir') && invTxt.includes(rp(259000)) && invTxt.includes('Bukti transfer: diterima'), 'invoice: subtotal, diskon, ongkir, total Rp259.000, status bukti diterima')
  await nav(g, 'Dashboard'); await nav(g, 'Pesanan'); await g.waitForTimeout(800)
  ok((await g.locator('button:has-text("Upload bukti transfer")').count()) === 0 && (await g.locator('button:has-text("Lihat bukti")').count()) >= 1, 'Gudang bisa melihat bukti, tidak bisa upload')
  ok((await api('/api/activities/' + tf.id + '/proof', { method: 'DELETE', token: TCS })).status === 403, 'CS tidak bisa menghapus bukti transfer')
  // Bukti ongkos kirim (terpisah dari bukti transfer; Gudang boleh upload)
  await g.locator('tr', { hasText: tf.invoiceNo }).locator('input[aria-label="Pilih file bukti ongkos kirim"]').setInputFiles({ name: 'resi-kargo.png', mimeType: 'image/png', buffer: PNG })
  await g.waitForTimeout(1500)
  const tf2 = (await api('/api/orders', { token: T })).data.orders.find(o => o.id === tf.id)
  ok(tf2.shippingProof && tf2.shippingProof.uploadedBy === 'Gina Gudang' && tf2.paymentProof.uploadedBy === 'Andi CS', 'Gudang upload bukti ongkir; bukti transfer tidak tertimpa')
  ok((await g.locator('tr', { hasText: tf.invoiceNo }).locator('[data-testid=ship-proof-cell]').textContent()).includes('✓ ada'), 'kolom Bukti Ongkir = ✓ ada')
  await g.locator('tr', { hasText: tf.invoiceNo }).locator('[data-testid=ship-proof-cell] button:has-text("Lihat bukti")').click(); await g.waitForSelector('img[alt="Bukti ongkos kirim"]')
  ok(await g.locator('img[alt="Bukti ongkos kirim"]').evaluate(i => i.complete && i.naturalWidth > 0), 'pratinjau bukti ongkir tampil')
  await g.click('button:has-text("Tutup")')
  const ps1 = await fetch(U + '/api/activities/' + tf.id + '/proof?kind=shipping', { headers: { Authorization: 'Bearer ' + TVW } })
  ok(ps1.status === 200 && (await fetch(U + '/api/activities/' + tf.id + '/proof?kind=shipping')).status === 401, 'bukti ongkir hanya bisa diambil setelah login')
  ok((await api('/api/activities/' + tf.id + '/proof?kind=shipping', { method: 'POST', token: TVW, body: { name: 'x.png', mime: 'image/png', data: PNG.toString('base64') } })).status === 403, 'Viewer tidak bisa upload bukti ongkir')
  ok((await api('/api/activities/' + tf.id + '/proof', { method: 'POST', token: TGD, body: { name: 'x.png', mime: 'image/png', data: PNG.toString('base64') } })).status === 403, 'Gudang tetap tidak bisa upload bukti transfer')
  ok((await api('/api/activities/' + tf.id + '/proof?kind=lain', { token: T })).status === 422, 'jenis bukti tak dikenal ditolak')
  await api('/api/activities/' + tf.id + '/proof?kind=shipping', { method: 'DELETE', token: T })
  const tf3 = (await api('/api/orders', { token: T })).data.orders.find(o => o.id === tf.id)
  ok(!tf3.shippingProof && tf3.paymentProof, 'hapus bukti ongkir tidak menghapus bukti transfer')

  // ================= 6c. EDIT DAFTAR PIC & AREA OLEH CS =================
  sec('Edit daftar PIC & area (CS)')
  await cs.goto(U); await cs.waitForSelector('text=Reseller Dashboard'); await nav(cs, 'Pengaturan')
  const picBox = cs.locator('[data-list=pic]'), areaBox = cs.locator('[data-list=area]')
  ok(!(await picBox.locator('input').first().getAttribute('readonly') !== null) && (await cs.locator('label:has-text("Pasif jika") + input').getAttribute('readonly')) !== null, 'CS bisa mengedit daftar, tapi aturan otomatis tetap terkunci')
  await picBox.locator('button:has-text("+ Tambah")').click(); await picBox.locator('input').last().fill('Rina')
  await areaBox.locator('button:has-text("+ Tambah")').click(); await areaBox.locator('input').last().fill('Bali')
  const cs1 = picBox.locator('input[value="CS 1"]')
  ok((await picBox.textContent()).includes('rs'), 'jumlah reseller pemakai tiap PIC ditampilkan')
  await cs1.locator('xpath=..').locator('button').click()
  await cs.click('button:has-text("Simpan Daftar")'); await cs.waitForTimeout(800)
  const st = (await api('/api/settings', { token: T })).data
  ok(st.pic.includes('Rina') && !st.pic.includes('CS 1') && st.area.includes('Bali'), 'daftar baru tersimpan: PIC Rina ditambah, CS 1 dihapus, area Bali ditambah')
  ok((await cs.locator('button:has-text("Tersimpan")').count()) === 1, 'tombol kembali ke status Tersimpan')
  await nav(cs, 'Data Reseller')
  await cs.locator('tr', { hasText: 'Toko Uji Satu' }).locator('button:has-text("Detail")').click()
  await drawer(cs).locator('button:has-text("Edit Data")').click()
  ok((await drawer(cs).locator('select').nth(2).inputValue()) === 'CS 1', 'reseller lama tetap menampilkan PIC CS 1 walau sudah dihapus dari daftar')
  ok((await drawer(cs).locator('select').nth(2).locator('option').allTextContents()).includes('Rina'), 'PIC baru Rina muncul di pilihan form reseller')
  await drawer(cs).locator('form button:has-text("Simpan")').click(); await cs.waitForTimeout(800)
  ok((await get(R1.id)).pic === 'CS 1', 'simpan tanpa mengubah PIC tidak menimpa nilai lama')
  await cs.click('button[aria-label=Tutup]')
  await nav(vw, 'Pengaturan')
  ok((await vw.locator('[data-list=pic] input').first().getAttribute('readonly')) !== null && (await vw.locator('button:has-text("Simpan Daftar")').count()) === 0, 'Viewer tidak bisa mengedit daftar')
  ok((await api('/api/settings/lists', { method: 'PUT', token: TGD, body: { pic: ['X'], channel: ['X'], area: ['X'] } })).status === 403, 'Gudang tidak bisa mengubah daftar lewat API')

  // ================= 7. FOLLOW-UP & COMPLAINT =================
  sec('Follow-up & complaint')
  const cmp = await api('/api/activities', { method: 'POST', token: TCS, body: { resellerId: R2.id, type: 'complaint', note: 'Pack bocor' } })
  ok(cmp.data.reseller.openComplaints === 1, 'complaint baru tercatat open')
  await nav(a, 'Follow-Up')
  ok((await a.locator('tr', { hasText: 'Pack bocor' }).count()) === 1, 'complaint tampil di halaman Follow-Up')
  await a.locator('tr', { hasText: 'Pack bocor' }).locator('button:has-text("Selesai")').click(); await a.waitForTimeout(800)
  ok((await get(R2.id)).openComplaints === 0, 'tombol Selesai menutup complaint')
  await a.locator('select').filter({ hasText: 'pilih reseller' }).selectOption(R2.id)
  const tpl = await a.locator('.pre').first().textContent()
  ok(tpl.includes('Toko Lama') && !tpl.includes('{nama}'), 'template WA mengisi {nama} otomatis')
  const wa = await a.locator('a:has-text("Buka WA")').first().getAttribute('href')
  ok(wa.startsWith('https://wa.me/62899?text='), 'tautan WA memakai format 62…', wa.slice(0, 40))
  ok((await a.locator('tr', { hasText: 'Toko Lama' }).count()) >= 1, 'reseller Pasif muncul di jadwal reaktivasi')

  // ================= 8. CMS =================
  sec('CMS')
  await nav(a, 'CMS'); await a.waitForSelector('text=Katalog Produk')
  await a.locator('button:has-text("+ Tambah")').first().click()
  const pin = a.locator('input[placeholder="Nama produk"]').last()
  await pin.click(); await pin.type('Mozza Original'); await a.locator('input[placeholder="Harga/pack (Rp)"]').last().fill('22500')
  ok((await pin.inputValue()) === 'Mozza Original', 'mengetik di CMS tidak kehilangan fokus')
  await a.click('button:has-text("Simpan Konten")'); await a.waitForTimeout(800)
  const cms2 = (await api('/api/cms', { token: T })).data
  ok(cms2.products.some(x => x.name === 'Mozza Original' && x.price === 22500), 'produk baru tersimpan di katalog')
  ok((await ord(R1.id, [{ product: 'Mozza Original', qty: 2, price: 22500 }])).status === 200, 'produk baru langsung bisa dipesan')
  ok((await ord(R1.id, [{ product: 'Mozza Hilang', qty: 2, price: 1 }])).status === 422, 'produk di luar katalog ditolak')

  // ================= 9. PENGATURAN =================
  sec('Pengaturan')
  const s0 = (await api('/api/settings', { token: T })).data
  ok((await api('/api/settings', { method: 'PUT', token: T, body: { ...s0, pasifDays: 90, churnDays: 60 } })).status === 422, 'pasif ≥ churn ditolak')
  ok((await api('/api/settings', { method: 'PUT', token: T, body: { ...s0, emailDomains: [] } })).status === 422, 'domain email kosong ditolak')
  await nav(a, 'Pengaturan')
  const compName = a.locator('label:has-text("Nama perusahaan") + input')
  await compName.fill('PT Citarasa Kuliner Indonesia'); await a.click('button:has-text("Simpan") >> nth=0'); await a.waitForTimeout(800)
  ok((await api('/api/settings', { token: T })).data.company.name === 'PT Citarasa Kuliner Indonesia', 'data perusahaan (kop invoice) tersimpan')
  ok((await api('/api/settings', { method: 'PUT', token: T, body: { ...s0, pasifDays: 20, churnDays: 30 } })).status === 200, 'ubah aturan pasif 20 / churn 30')
  ok((await get(R2.id)).status === 'Churn', 'status reseller langsung dihitung ulang (40 hari → Churn)')
  await api('/api/settings', { method: 'PUT', token: T, body: s0 })

  // ================= 10. DASHBOARD KONSISTEN =================
  sec('Dashboard konsisten dengan data')
  await api('/api/admin/seed', { method: 'POST', token: T })
  const all = (await api('/api/resellers', { token: T })).data
  const dash = (await api('/api/dashboard', { token: T })).data
  const ordsAll = (await api('/api/orders', { token: T })).data
  ok(dash.kpi.total === all.length, `total reseller dashboard = ${all.length}`)
  ok(dash.kpi.revenue === all.reduce((s, r) => s + r.totalRevenue, 0), 'revenue dashboard = jumlah revenue semua reseller')
  ok(dash.kpi.revenue === ordsAll.orders.reduce((s, o) => s + o.amount, 0), 'revenue dashboard = jumlah semua pesanan')
  ok(Object.values(dash.kpi.byStatus).reduce((s, n) => s + n, 0) === all.length, 'Lead+Aktif+Pasif+Churn = total reseller')
  ok(dash.stages.reduce((s, x) => s + x.count, 0) === all.length, 'jumlah per tahap = total reseller')
  ok(dash.funnel[0].count === all.length && dash.funnel.every((f, i) => i === 0 || f.count <= dash.funnel[i - 1].count), 'funnel menurun dan diawali total')
  ok(dash.monthly.reduce((s, m) => s + m.revenue, 0) <= dash.kpi.revenue, 'revenue 12 bulan ≤ total revenue')
  ok(dash.kpi.repeat <= dash.kpi.buyers && dash.kpi.buyers <= dash.kpi.total, 'repeat ≤ pembeli ≤ total')
  const ocount = Object.values(dash.orderCounts).reduce((s, n) => s + n, 0)
  ok(ocount === ordsAll.orders.length, 'jumlah status pesanan = jumlah pesanan')
  await nav(a, 'Dashboard'); await a.waitForTimeout(600)
  ok((await a.locator('.kpi-v').first().textContent()) === String(all.length), 'kartu Total Reseller di layar sesuai')
  const per = a.locator('select[aria-label=Periode]')
  await per.selectOption('30d'); await a.waitForTimeout(700)
  const d30 = (await api(`/api/dashboard?from=${daysAgo(29)}&to=${today}`, { token: T })).data
  ok((await a.locator('.kpi-v').nth(3).textContent()) === rp(d30.kpi.revenue), 'preset 30 hari: kartu revenue = API ' + daysAgo(29) + '…' + today + ' (' + rp(d30.kpi.revenue) + ')')
  ok(a.url().includes('p=30d'), 'periode tersimpan di alamat halaman (bisa dibagikan)')
  // rentang kustom: 3 hari terakhir sampai kemarin
  await per.selectOption('custom'); await a.waitForTimeout(300)
  await a.fill('input[aria-label="Dari tanggal"]', daysAgo(6)); await a.fill('input[aria-label="Sampai tanggal"]', daysAgo(1))
  await a.click('button:has-text("Terapkan")'); await a.waitForTimeout(800)
  const dRange = (await api(`/api/dashboard?from=${daysAgo(6)}&to=${daysAgo(1)}`, { token: T })).data
  const ordRange = (await api('/api/orders', { token: T })).data.orders.filter(o => o.date >= daysAgo(6) && o.date <= daysAgo(1))
  ok(dRange.kpi.revenue === ordRange.reduce((s, o) => s + o.amount, 0) && dRange.kpi.orders === ordRange.length, `rentang kustom: revenue = jumlah ${ordRange.length} pesanan di rentang (${rp(dRange.kpi.revenue)})`)
  ok((await a.locator('.kpi-v').nth(3).textContent()) === rp(dRange.kpi.revenue), 'rentang kustom: kartu revenue di layar sesuai')
  ok((await a.locator('[data-testid=range-banner]').textContent()).includes('–'), 'label periode menampilkan rentang tanggal')
  const topScreen = await a.locator('text=Top Reseller by Revenue').locator('xpath=ancestor::div[contains(@class,"card")]').textContent()
  ok(dRange.top.every(x => topScreen.includes(x.name)) && dRange.top.every(x => ordRange.some(o => o.resellerId === x.id)), 'Top Reseller hanya berisi reseller yang order di rentang')
  ok(dRange.pics.reduce((s, p) => s + p.revenue, 0) === dRange.kpi.revenue, 'revenue per PIC menjumlah ke revenue periode')
  ok(JSON.stringify(dRange.kpi.byStatus) === JSON.stringify(dash.kpi.byStatus) && dRange.stages.every((s, i) => s.count === dash.stages[i].count), 'status & tahap tidak berubah oleh rentang (kondisi hari ini)')
  await a.reload(); await a.waitForSelector('text=Reseller Dashboard'); await a.waitForTimeout(600)
  ok((await a.locator('input[aria-label="Dari tanggal"]').inputValue()) === daysAgo(6) && (await a.locator('.kpi-v').nth(3).textContent()) === rp(dRange.kpi.revenue), 'rentang tetap sama setelah halaman dimuat ulang')
  await a.fill('input[aria-label="Dari tanggal"]', daysAgo(1)); await a.fill('input[aria-label="Sampai tanggal"]', daysAgo(5))
  await a.click('button:has-text("Terapkan")'); await a.waitForTimeout(300)
  ok((await a.locator('[data-testid=date-range] [role=alert]').count()) === 1 || (await a.locator('input[aria-label="Dari tanggal"]').inputValue()) !== daysAgo(1), 'rentang terbalik (mulai > akhir) ditolak')
  ok((await api(`/api/dashboard?from=${daysAgo(1)}&to=${daysAgo(5)}`, { token: T })).status === 422, 'API menolak rentang terbalik')
  await per.selectOption('lastmonth'); await a.waitForTimeout(700)
  const lm0 = new Date(today.slice(0, 7) + '-01T00:00:00Z'); lm0.setUTCMonth(lm0.getUTCMonth() - 1)
  const lmEnd = new Date(today.slice(0, 7) + '-01T00:00:00Z'); lmEnd.setUTCDate(0)
  const dLast = (await api(`/api/dashboard?from=${lm0.toISOString().slice(0, 10)}&to=${lmEnd.toISOString().slice(0, 10)}`, { token: T })).data
  ok((await a.locator('.kpi-v').nth(3).textContent()) === rp(dLast.kpi.revenue), `preset Bulan lalu = ${lm0.toISOString().slice(0, 10)}…${lmEnd.toISOString().slice(0, 10)} (${rp(dLast.kpi.revenue)})`)
  await per.selectOption('all'); await a.waitForTimeout(600)
  ok((await a.locator('.kpi-v').nth(3).textContent()) === rp(dash.kpi.revenue), 'kembali ke Semua periode: revenue total')

  // ================= 10z. RESELLER BARU =================
  sec('Reseller baru')
  await nav(a, 'Dashboard'); await a.locator('select[aria-label=Periode]').selectOption('all'); await a.waitForSelector('[data-testid=new-resellers]')
  const nrName = 'Toko Baru E2E ' + Date.now()
  const nr = await api('/api/resellers', { method: 'POST', token: T, body: { name: nrName, phone: '0899' + String(Date.now()).slice(-8), area: 'Bandung', pic: 'CS 1' } })
  ok(nr.status === 200 && nr.data.joinedDate === today, 'reseller baru punya tanggal daftar hari ini')
  const dNew = (await api('/api/dashboard', { token: T })).data
  ok(dNew.newResellers[0].id === nr.data.id && dNew.newResellers.length <= 10, 'API: reseller terbaru di urutan pertama (maks 10)')
  await a.reload(); await a.waitForSelector('[data-testid=new-resellers] tbody tr')
  const nrFirst = await a.locator('[data-testid=new-resellers] tbody tr').first().textContent()
  ok(nrFirst.includes(nrName) && nrFirst.includes('Hari ini') && nrFirst.includes('Belum order'), 'Dashboard: kartu Reseller Baru menampilkan pendaftar terbaru + label Hari ini & Belum order')
  await a.locator('select[aria-label=Periode]').selectOption('today'); await a.waitForTimeout(700)
  const dToday = (await api(`/api/dashboard?from=${today}&to=${today}`, { token: T })).data
  ok(dToday.newResellersTotal === dToday.kpi.newInPeriod && (await a.locator('[data-testid=new-resellers] tbody tr').count()) === dToday.newResellers.length, `periode Hari ini: ${dToday.newResellersTotal} reseller baru, sama dengan KPI`)
  await a.locator('select[aria-label=Periode]').selectOption('all'); await a.waitForTimeout(500)
  await a.click('[data-testid=new-resellers] a:has-text("Lihat semua")'); await a.waitForSelector('select[aria-label=Urutkan]')
  const rFirst = await a.locator('table tbody tr').first().textContent()
  ok(rFirst.includes(nrName) && rFirst.includes('Baru') && rFirst.includes(today), 'Data Reseller: urut terbaru, badge Baru & kolom Tgl Daftar')
  await a.locator('select[aria-label=Urutkan]').selectOption('revenue'); await a.waitForTimeout(300)
  const topRev = (await api('/api/resellers', { token: T })).data.sort((x, y) => y.totalRevenue - x.totalRevenue)[0]
  ok(a.url().includes('sort=revenue') && (await a.locator('table tbody tr').first().textContent()).includes(topRev.name), 'urut Revenue tertinggi berfungsi & tersimpan di alamat')
  await api('/api/resellers/' + nr.data.id, { method: 'DELETE', token: T })
  await nav(a, 'Dashboard'); await a.waitForTimeout(500)

  // ================= 10a. PESANAN: RENTANG TANGGAL =================
  sec('Pesanan: rentang tanggal')
  await nav(a, 'Pesanan'); await a.waitForSelector('[data-testid=orders-range]')
  const oPer = a.locator('select[aria-label=Periode]')
  const oApi = async (f, t) => (await api(`/api/orders?from=${f}&to=${t}`, { token: T })).data
  const oRows = () => a.locator('table').first().locator('tbody tr').count()
  const oMonth = await oApi(today.slice(0, 7) + '-01', today)
  ok((await oPer.inputValue()) === 'month' && (await a.locator('.kpi-v').nth(3).textContent()) === rp(oMonth.totals.revenue), `bawaan Bulan ini: revenue ${rp(oMonth.totals.revenue)}`)
  await oPer.selectOption('7d'); await a.waitForTimeout(700)
  const o7 = await oApi(daysAgo(6), today)
  ok((await a.locator('.kpi-v').nth(3).textContent()) === rp(o7.totals.revenue) && o7.orders.every(o => o.date >= daysAgo(6) && o.date <= today), `7 hari terakhir: ${o7.orders.length} pesanan, ${rp(o7.totals.revenue)}`)
  ok((await a.locator('.kpi-v').nth(0).textContent()) === String(o7.counts.to_ship) && (await a.locator('.kpi-v').nth(2).textContent()) === String(o7.counts.completed), 'kartu status mengikuti periode')
  await oPer.selectOption('custom')
  await a.fill('input[aria-label="Dari tanggal"]', daysAgo(40)); await a.fill('input[aria-label="Sampai tanggal"]', daysAgo(8)); await a.click('button:has-text("Terapkan")'); await a.waitForTimeout(700)
  const oC = await oApi(daysAgo(40), daysAgo(8))
  ok(oC.orders.length > 0 && (await oRows()) === oC.orders.length && (await a.locator('.kpi-v').nth(3).textContent()) === rp(oC.totals.revenue), `rentang kustom lintas bulan: ${oC.orders.length} baris, ${rp(oC.totals.revenue)}`)
  ok(a.url().includes('p=custom') && a.url().includes('from=' + daysAgo(40)), 'rentang tersimpan di alamat halaman')
  await a.reload(); await a.waitForSelector('[data-testid=orders-range]'); await a.waitForTimeout(600)
  ok((await a.locator('input[aria-label="Dari tanggal"]').inputValue()) === daysAgo(40) && (await oRows()) === oC.orders.length, 'rentang tetap setelah dimuat ulang')
  ok(oC.backlogOutside === 0 || (await a.locator('[data-testid=orders-range] .note').count()) === 1, `peringatan pesanan belum selesai di luar periode (${oC.backlogOutside})`)
  ok((await api(`/api/orders?from=${daysAgo(1)}&to=${daysAgo(5)}`, { token: T })).status === 422, 'API menolak rentang terbalik')
  await a.locator('select[aria-label=Periode]').selectOption('all'); await a.waitForTimeout(700)
  const oAll = (await api('/api/orders', { token: T })).data
  ok(oC.totals.revenue === oAll.orders.filter(o => o.date >= daysAgo(40) && o.date <= daysAgo(8)).reduce((x, o) => x + o.amount, 0), 'revenue rentang = jumlah pesanan pada tanggal tsb')
  ok((await a.locator('.kpi-v').nth(3).textContent()) === rp(oAll.totals.revenue) && (await a.locator('[data-testid=orders-range] .note').count()) === 0, 'Semua periode: revenue total, tanpa peringatan')
  await nav(a, 'Dashboard')

  // ================= 10b. PERFORMA WEEK-TO-WEEK / MONTH-TO-MONTH =================
  sec('Performa WoW & MoM')
  // tambah pesanan tersebar 10 minggu agar perbandingan bermakna
  const resAll = (await api('/api/resellers', { token: T })).data
  const prodNames = ['Mozza Balado', 'Mozza BBQ', 'Mozza Asin Pedas', 'Mozza Ayam Bawang', 'Mozza Jagung Bakar']
  let sd = 11; const rnd = () => (sd = (sd * 16807) % 2147483647) / 2147483647
  for (let i = 0; i < 40; i++) await ord(resAll[Math.floor(rnd() * resAll.length)].id, [{ product: prodNames[Math.floor(rnd() * 5)], qty: 5 + Math.floor(rnd() * 40), price: 23800 }], { date: daysAgo(Math.floor(rnd() * 70)) })
  const allOrders = (await api('/api/orders', { token: T })).data.orders
  const sumR = (a2, b2) => allOrders.filter(o => o.date >= a2 && o.date <= b2).reduce((s2, o) => ({ rev: s2.rev + o.amount, n: s2.n + 1, packs: s2.packs + o.qty, buyers: s2.buyers.add(o.resellerId) }), { rev: 0, n: 0, packs: 0, buyers: new Set() })
  const addD = (iso, n2) => { const x = new Date(iso + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n2); return x.toISOString().slice(0, 10) }
  const dow = (new Date(today + 'T00:00:00Z').getUTCDay() + 6) % 7  // Senin = 0
  const monday = addD(today, -dow)
  const pw = (await api('/api/performance?granularity=week&n=8', { token: T })).data
  let weekOk = true
  for (let i = 0; i < 8; i++) {
    const s0 = addD(monday, -7 * (7 - i)), e0 = addD(s0, 6), b0 = pw.series[i]
    const cur = sumR(s0, e0 < today ? e0 : today)
    if (b0.from !== s0 || b0.revenue !== cur.rev || b0.orders !== cur.n || b0.packs !== cur.packs || b0.buyers !== cur.buyers.size) { weekOk = false; console.log('  minggu', s0, b0.revenue, cur.rev) }
  }
  ok(weekOk, '8 minggu: revenue, order, pack, reseller per minggu (Senin–Minggu) = hitung ulang dari data pesanan mentah')
  const cw = pw.series[7], prevTD = sumR(addD(monday, -7), addD(today, -7))
  ok(cw.partial && cw.compareFrom === addD(monday, -7) && cw.compareTo === addD(today, -7) && cw.prev.revenue === prevTD.rev, `minggu berjalan dibandingkan adil: ${monday}…${today} vs ${addD(monday, -7)}…${addD(today, -7)}`)
  const expPct = prevTD.rev ? Math.round((cw.revenue - prevTD.rev) / prevTD.rev * 1000) / 10 : null
  ok(cw.delta.revenue.pct === expPct, `Δ revenue minggu ini = ${expPct}%`)
  const full = pw.series[6], fullPrev = sumR(addD(monday, -14), addD(monday, -8))
  ok(!full.partial && full.prev.revenue === fullPrev.rev, 'minggu lalu (penuh) dibandingkan dengan minggu sebelumnya penuh')
  const pm = (await api('/api/performance?granularity=month&n=3', { token: T })).data
  const mStart = today.slice(0, 8) + '01'
  const lastMStart = (() => { const x = new Date(mStart + 'T00:00:00Z'); x.setUTCMonth(x.getUTCMonth() - 1); return x.toISOString().slice(0, 10) })()
  // Di hari terakhir bulan, bulan ini sudah penuh → pembandingnya bulan lalu penuh; selain itu, s/d tanggal yang sama (dibatasi akhir bulan lalu).
  const lastMEnd = addD(mStart, -1), monthDone = addD(today, 1).slice(8) === '01'
  const lastMSame = monthDone || lastMStart.slice(0, 8) + today.slice(8) > lastMEnd ? lastMEnd : lastMStart.slice(0, 8) + today.slice(8)
  ok(pm.series[2].revenue === sumR(mStart, today).rev && pm.series[2].prev.revenue === sumR(lastMStart, lastMSame).rev, `bulan berjalan (MTD) vs ${lastMStart}…${lastMSame}`)
  ok(pm.series[1].revenue === sumR(lastMStart, addD(mStart, -1)).rev, 'bulan lalu penuh = jumlah pesanan bulan lalu')
  // UI
  await nav(a, 'Performa'); await a.waitForSelector('[data-testid=perf-table]')
  const kpiTxt = await a.locator('[data-testid=perf-kpis]').textContent()
  ok(kpiTxt.includes(rp(cw.revenue)) && kpiTxt.includes('Pembanding: ' + rp(cw.prev.revenue)), 'kartu Revenue minggu ini & pembanding tampil sesuai API')
  const deltaTxt = (await a.locator('[data-testid=perf-kpis] [data-testid=delta]').first().textContent()).trim()
  const expTxt = expPct === null ? 'baru' : expPct > 0 ? '▲ ' + expPct.toLocaleString('id-ID') + '%' : expPct < 0 ? '▼ ' + Math.abs(expPct).toLocaleString('id-ID') + '%' : '0%'
  ok(deltaTxt === expTxt, `badge delta revenue tampil "${expTxt}"`, deltaTxt)
  ok((await a.locator('[data-testid=perf-table] tbody tr').count()) === 8, 'tabel week-to-week berisi 8 minggu')
  ok((await a.locator('[data-testid=perf-table] tbody tr').first().textContent()).includes('berjalan'), 'baris teratas = minggu berjalan, diberi label "berjalan"')
  ok((await a.locator('svg[role=img] path').count()) >= 7, 'grafik revenue per minggu tampil')
  await a.locator('svg[role=img] g').nth(5).hover(); ok(await a.locator('[data-testid=chart-tip]').isVisible(), 'tooltip grafik muncul saat diarahkan')
  await a.click('button[role=tab]:has-text("Bulanan")'); await a.waitForTimeout(700)
  ok(a.url().includes('g=month') && (await a.locator('[data-testid=perf-table] tbody tr').count()) === 6, 'tab Bulanan: 6 bulan, tersimpan di URL')
  ok((await a.locator('[data-testid=perf-kpis]').textContent()).includes(rp(sumR(mStart, today).rev)), 'kartu revenue bulan ini = MTD')
  ok((await a.locator('text=Revenue per PIC').count()) === 1 && (await a.locator('text=Pack per produk').count()) === 1, 'rincian per PIC & per produk tampil')
  const pmPic = (await api('/api/performance?granularity=month&n=3', { token: T })).data.byPic
  ok(pmPic.reduce((s2, x) => s2 + x.cur, 0) === sumR(mStart, today).rev, 'revenue per PIC bulan ini menjumlah ke revenue MTD')
  // Tab Rentang (custom date) di Performa
  await a.click('button[role=tab]:has-text("Rentang")'); await a.waitForTimeout(800)
  ok(a.url().includes('g=custom') && (await a.locator('select[aria-label=Periode]').inputValue()) === '30d', 'tab Rentang: default 30 hari terakhir')
  ok((await a.locator('select[aria-label=Periode] option[value=all]').count()) === 0, 'pilihan "Semua periode" tidak tersedia di Rentang (butuh pembanding)')
  ok((await a.locator('select[aria-label="Rincian per"]').inputValue()) === 'day' && (await a.locator('[data-testid=perf-table] tbody tr').count()) === 30, 'rentang 30 hari otomatis dirinci harian (30 baris)')
  const s30 = sumR(daysAgo(29), today), p30 = sumR(daysAgo(59), daysAgo(30))
  ok((await a.locator('[data-testid=perf-kpis]').textContent()).includes(rp(s30.rev)) && (await a.locator('[data-testid=perf-kpis]').textContent()).includes('Pembanding: ' + rp(p30.rev)), `30 hari: ${rp(s30.rev)} vs 30 hari sebelumnya ${rp(p30.rev)}`)
  await a.locator('select[aria-label=Periode]').selectOption('custom'); await a.waitForTimeout(300)
  const cFrom = daysAgo(45), cTo = daysAgo(10)
  await a.fill('input[aria-label="Dari tanggal"]', cFrom); await a.fill('input[aria-label="Sampai tanggal"]', cTo); await a.click('button:has-text("Terapkan")'); await a.waitForTimeout(900)
  const len = 36, sC = sumR(cFrom, cTo), pC = sumR(daysAgo(81), daysAgo(46))
  const apiC = (await api(`/api/performance?from=${cFrom}&to=${cTo}&granularity=week`, { token: T })).data
  ok((await a.locator('select[aria-label="Rincian per"]').inputValue()) === 'week', 'rentang 36 hari otomatis dirinci mingguan')
  ok(apiC.summary.revenue === sC.rev && apiC.summary.prev.revenue === pC.rev && apiC.summary.compareFrom === daysAgo(81), `rentang kustom ${cFrom}…${cTo}: revenue & pembanding (${daysAgo(81)}…${daysAgo(46)}) = hitung ulang`)
  ok(apiC.series.reduce((x, y) => x + y.revenue, 0) === sC.rev && apiC.series[0].from === cFrom && apiC.series[apiC.series.length - 1].to === cTo, 'rincian mingguan menjumlah ke total rentang; minggu tepi dipotong di batas rentang')
  ok((await a.locator('[data-testid=perf-kpis]').textContent()).includes(rp(sC.rev)), 'kartu revenue periode tampil sesuai')
  ok((await a.locator('[data-testid=perf-table]').textContent()).includes('sebagian'), 'minggu yang terpotong batas rentang diberi label "sebagian"')
  ok(apiC.byPic.reduce((x, y) => x + y.cur, 0) === sC.rev && apiC.byPic.reduce((x, y) => x + y.prev, 0) === pC.rev, 'revenue per PIC = total rentang & total pembanding')
  ok(a.url().includes('from=' + cFrom) && a.url().includes('to=' + cTo), 'rentang tersimpan di URL')
  await a.locator('select[aria-label="Rincian per"]').selectOption('month'); await a.waitForTimeout(700)
  const apiM = (await api(`/api/performance?from=${cFrom}&to=${cTo}&granularity=month`, { token: T })).data
  ok((await a.locator('[data-testid=perf-table] tbody tr').count()) === apiM.series.length && apiM.series.reduce((x, y) => x + y.revenue, 0) === sC.rev, `rincian bulanan: ${apiM.series.length} baris, total sama`)
  await a.reload(); await a.waitForSelector('[data-testid=perf-table]')
  ok((await a.locator('select[aria-label="Rincian per"]').inputValue()) === 'month' && (await a.locator('input[aria-label="Dari tanggal"]').inputValue()) === cFrom, 'rentang & rincian tetap setelah dimuat ulang')
  await a.locator('select[aria-label=Periode]').selectOption('custom')
  await a.fill('input[aria-label="Dari tanggal"]', daysAgo(150)); await a.fill('input[aria-label="Sampai tanggal"]', today); await a.click('button:has-text("Terapkan")'); await a.waitForTimeout(400)
  await a.locator('select[aria-label="Rincian per"]').selectOption('day'); await a.waitForTimeout(700)
  ok((await a.locator('[role=alert]').textContent()).includes('maksimal 92 hari') && (await a.locator('select[aria-label="Rincian per"]').count()) === 1, 'harian > 92 hari ditolak dengan pesan jelas, pilihan rincian tetap tersedia')
  await a.locator('select[aria-label="Rincian per"]').selectOption('week'); await a.waitForTimeout(800)
  ok((await a.locator('[data-testid=perf-table]').count()) === 1, 'beralih ke mingguan langsung menampilkan data')
  await a.click('button[role=tab]:has-text("Mingguan")'); await a.waitForTimeout(600)
  ok(!a.url().includes('g=custom') && (await a.locator('[data-testid=perf-table] tbody tr').count()) === 8, 'kembali ke tab Mingguan normal')

  // Delta di Dashboard
  await nav(a, 'Dashboard'); await a.locator('select[aria-label=Periode]').selectOption('7d'); await a.waitForTimeout(800)
  const d7 = (await api(`/api/dashboard?from=${daysAgo(6)}&to=${today}`, { token: T })).data
  const prev7 = sumR(daysAgo(13), daysAgo(7)).rev
  ok(d7.compare.from === daysAgo(13) && d7.compare.kpi.revenue === prev7, 'Dashboard 7 hari dibandingkan 7 hari sebelumnya')
  ok((await a.locator('.card', { hasText: 'Revenue Periode' }).textContent()).includes(rp(prev7)), 'kartu revenue Dashboard menampilkan pembanding & delta')
  await vw.goto(U); await vw.waitForSelector('text=Reseller Dashboard'); await nav(vw, 'Performa')
  ok((await vw.locator('[data-testid=perf-table]').count()) === 1, 'Viewer bisa melihat halaman Performa')
  ok((await api('/api/performance?granularity=year', { token: T })).status === 422, 'granularity tidak dikenal ditolak')

  // ================= 11. EXPORT, MOBILE, KEAMANAN =================
  sec('Export, mobile, keamanan')
  await nav(a, 'Data Reseller')
  const [dl] = await Promise.all([a.waitForEvent('download', { timeout: 5000 }).catch(() => null), a.click('button:has-text("Export CSV")')])
  ok(dl && dl.suggestedFilename() === 'reseller.csv', 'Export CSV mengunduh reseller.csv')
  const m = await newPage(b, { width: 390, height: 844 }); await login(m, 'andi@citarasakuliner.com', 'andi12345')
  const ow = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  ok(ow <= 2, 'tampilan HP (390px): tidak ada scroll horizontal di dashboard', 'kelebihan ' + ow + 'px')
  await m.click('nav a:has-text("Performa")'); await m.waitForSelector('[data-testid=perf-table]')
  const ow2 = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  ok(ow2 <= 2, 'tampilan HP: halaman Performa tidak melebar ke samping', 'kelebihan ' + ow2 + 'px')
  await m.click('button[role=tab]:has-text("Rentang")'); await m.waitForTimeout(700)
  const ow3 = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  ok(ow3 <= 2 && (await m.locator('[data-testid=perf-kpis]').count()) === 1, 'tampilan HP: tab Rentang tidak melebar ke samping', 'kelebihan ' + ow3 + 'px')
  await m.click('nav a:has-text("Data Reseller")'); await m.waitForTimeout(400)
  await m.locator('button:has-text("Detail")').first().click(); await m.waitForTimeout(400)
  ok(await drawer(m).isVisible(), 'detail reseller terbuka di HP')
  ok((await fetch(U + '/..%2fapp%2fconfig.py').then(r => r.text())).includes('JWT_SECRET') === false, 'path traversal tertutup')
  ok((await fetch(U + '/api/tidak-ada')).status === 404, 'endpoint API tak dikenal → 404')
  ok((await api('/api/resellers', { method: 'POST', token: T, body: { name: 'a'.repeat(500) } })).status === 422, 'nama terlalu panjang ditolak')
  const xss = (await api('/api/resellers', { method: 'POST', token: T, body: { name: '<img src=x onerror=alert(1)>', phone: '0' } })).data
  await nav(a, 'Data Reseller'); await a.waitForTimeout(500)
  ok((await a.locator('img[src=x]').count()) === 0, 'nama berisi HTML tidak dieksekusi (aman XSS)')
  await api('/api/resellers/' + xss.id, { method: 'DELETE', token: T })

  // ================= ANIMASI HALUS =================
  sec('Animasi halus')
  const mctx = await b.newContext({ viewport: { width: 1400, height: 950 } })  // gerakan aktif
  const mo = await mctx.newPage()
  mo.on('pageerror', e => errors.push(`[${section}] PAGE: ${e.message}`))
  await mo.route('**/api/dashboard*', async r => { await new Promise(x => setTimeout(x, 500)); r.continue() })
  await login(mo, 'admin@crk.local', 'admin123')
  await mo.goto(U); ok(await mo.waitForSelector('[data-testid=skeleton]', { timeout: 4000 }).then(() => true).catch(() => false), 'kerangka (skeleton) tampil saat dashboard dimuat')
  await mo.waitForSelector('.kpi-v [data-final]')
  const early = await mo.locator('.kpi-v [data-final]').nth(3).textContent()
  await mo.waitForTimeout(900)
  const kp = mo.locator('.kpi-v [data-final]')
  const finals = await kp.evaluateAll(els => els.map(e => [e.textContent, e.dataset.final, e.getAttribute('aria-label')]))
  ok(finals.length === 4 && finals.every(([t, f, l]) => t === f && l === f), 'angka KPI selesai menghitung tepat di nilai akhir: ' + finals.map(x => x[0]).join(' · '))
  const dM = (await api('/api/dashboard', { token: T })).data
  ok(finals[3][0] === rp(dM.kpi.revenue) && early !== undefined, `nilai akhir = data API (${rp(dM.kpi.revenue)}); saat mulai tampil "${early}"`)
  ok((await mo.locator('.bar-fill').count()) > 3 && (await mo.locator('.bar-fill').first().evaluate(e => getComputedStyle(e).animationName)) === 'bar-in', 'batang grafik tumbuh dari kiri')
  ok((await mo.locator('main .page-in').evaluate(e => getComputedStyle(e).animationName)) === 'page-in', 'halaman muncul dengan transisi halus')
  await nav(mo, 'Data Reseller'); await mo.waitForSelector('table tbody tr')
  ok((await mo.locator('tr.row-new').count()) === 0, 'tidak ada sorotan saat daftar pertama kali dibuka')
  const fl = await api('/api/resellers', { method: 'POST', token: T, body: { name: 'Toko Sorot E2E', phone: '0877' + String(Date.now()).slice(-8) } })
  await mo.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')) })
  await mo.waitForSelector('tr.row-new', { timeout: 5000 }).catch(() => {})
  ok((await mo.locator('tr.row-new').count()) === 1 && (await mo.locator('tr.row-new').textContent()).includes('Toko Sorot E2E'), 'reseller yang baru masuk disorot sebentar')
  await mo.waitForTimeout(3000)
  ok((await mo.locator('tr.row-new').count()) === 0, 'sorotan hilang sendiri setelah ±2,6 detik')
  await mo.click('table tbody tr:first-child button:has-text("Detail")'); await mo.waitForTimeout(500)
  ok((await drawer(mo).count()) === 1 && (await mo.locator('div.fixed.inset-0.bg-ink\\/35').evaluate(e => getComputedStyle(e).opacity)) === '1', 'drawer bergeser masuk + latar meredup')
  await api('/api/resellers/' + fl.data.id, { method: 'DELETE', token: T })
  const red = await (await b.newContext({ reducedMotion: 'reduce' })).newPage()
  await login(red, 'admin@crk.local', 'admin123'); await red.waitForSelector('.kpi-v [data-final]')
  const redNow = await red.locator('.kpi-v [data-final]').evaluateAll(els => els.every(e => e.textContent === e.dataset.final))
  const redDur = await red.locator('.bar-fill').first().evaluate(e => parseFloat(getComputedStyle(e).animationDuration))
  ok(redNow && redDur < 0.01, 'mode "kurangi gerakan": angka langsung final & animasi dimatikan')
  await a.goto(U + '/invoice/' + (await api('/api/orders', { token: T })).data.orders[0].id); await a.waitForSelector('text=INVOICE')
  ok((await a.locator('.page-in, .bar-fill, [data-final]').count()) === 0, 'halaman Invoice tanpa animasi')

  // ================= FEEDBACK RESELLER =================
  sec('Feedback reseller')
  const fs = require('fs'), path = require('path'), os = require('os') // eslint-disable-line
  const fbRes = (await api('/api/resellers', { method: 'POST', token: T, body: { name: 'Toko Feedback E2E', phone: '0855' + String(Date.now()).slice(-8), area: 'Bandung', pic: 'CS 1' } })).data
  await a.goto(U); await a.waitForSelector('text=Reseller Dashboard'); await nav(a, 'Feedback Reseller'); await a.waitForSelector('[data-testid=feedback-kpis]')
  const fb0 = (await api('/api/feedback', { token: T })).data.summary.total
  // isi manual
  await a.click('button:has-text("+ Feedback")'); await a.waitForSelector('[data-testid=feedback-form]')
  await a.click('button:has-text("Simpan Feedback")'); await a.waitForTimeout(200)
  ok((await a.locator('[data-testid=feedback-form] [role=alert]').textContent()).includes('Pilih reseller'), 'form: reseller wajib dipilih')
  await a.locator('select[aria-label=Reseller]').selectOption(fbRes.id)
  await a.locator('select[aria-label=Kategori]').selectOption('Kemasan')
  await a.click('button[aria-label="4 bintang"]')
  await a.click('button:has-text("Simpan Feedback")'); await a.waitForTimeout(200)
  ok((await a.locator('[data-testid=feedback-form] [role=alert]').textContent()).includes('wajib diisi'), 'form: isi feedback wajib')
  await a.fill('textarea[aria-label="Isi feedback"]', 'Kemasan baru lebih kuat, tolong tambah ukuran 1 kg')
  await a.click('button:has-text("Simpan Feedback")'); await a.waitForTimeout(900)
  let fbAll = (await api('/api/feedback', { token: T })).data
  const fbNew = fbAll.feedback.find(f => f.text.startsWith('Kemasan baru lebih kuat'))
  ok(fbAll.summary.total === fb0 + 1 && fbNew && fbNew.linked && fbNew.rating === 4 && fbNew.category === 'Kemasan' && fbNew.date === today, 'isi manual: feedback tersimpan & tertaut ke reseller')
  const fbRow = a.locator('[data-testid=feedback-table] tbody tr', { hasText: 'Kemasan baru lebih kuat' })
  ok((await fbRow.count()) === 1 && (await fbRow.textContent()).includes('Toko Feedback E2E') && (await fbRow.locator('[aria-label="Rating 4 dari 5"]').count()) === 1, 'baris feedback tampil di tabel dengan rating bintang')
  // manual: bukan reseller terdaftar
  await a.click('button:has-text("+ Feedback")'); await a.waitForSelector('[data-testid=feedback-form]')
  await a.check('[data-testid=feedback-form] input[type=checkbox]')
  await a.fill('input[aria-label="Nama pemberi feedback"]', 'Calon Reseller Garut')
  await a.fill('textarea[aria-label="Isi feedback"]', 'MOQ 60 pack terlalu berat untuk coba dulu')
  await a.locator('select[aria-label=Kategori]').selectOption('Harga')
  await a.click('button[aria-label="2 bintang"]')
  await a.click('button:has-text("Simpan Feedback")'); await a.waitForTimeout(900)
  fbAll = (await api('/api/feedback', { token: T })).data
  const fbMan = fbAll.feedback.find(f => f.resellerName === 'Calon Reseller Garut')
  ok(fbMan && !fbMan.linked && fbMan.rating === 2, 'isi manual untuk nama yang bukan reseller terdaftar')
  // ubah status langsung dari tabel
  await fbRow.locator('select').selectOption('progress'); await a.waitForTimeout(900)
  ok((await api('/api/feedback', { token: T })).data.feedback.find(f => f.id === fbNew.id).status === 'progress', 'status diubah dari tabel → Ditindaklanjuti')
  // ubah isi (tindak lanjut)
  await a.locator('[data-testid=feedback-table] tbody tr', { hasText: 'Kemasan baru lebih kuat' }).locator('button:has-text("Ubah")').click(); await a.waitForSelector('[data-testid=feedback-form]')
  await a.fill('textarea[aria-label="Tindak lanjut"]', 'Diteruskan ke tim produk'); await a.locator('[data-testid=feedback-form] select[aria-label=Status]').selectOption('done')
  await a.click('button:has-text("Simpan Feedback")'); await a.waitForTimeout(900)
  const fbUpd = (await api('/api/feedback', { token: T })).data.feedback.find(f => f.id === fbNew.id)
  ok(fbUpd.status === 'done' && fbUpd.followUp === 'Diteruskan ke tim produk' && fbUpd.rating === 4 && fbUpd.linked, 'ubah feedback: tindak lanjut & status tersimpan, data lain utuh')
  // impor CSV
  const csvTmp = path.join(os.tmpdir(), 'feedback-e2e.csv')
  fs.writeFileSync(csvTmp, fs.readFileSync(path.join(__dirname, 'fixtures/feedback.csv'), 'utf8').replace('__RESELLER__', 'toko feedback e2e'))
  await a.click('button:has-text("Impor File")'); await a.waitForSelector('[data-testid=feedback-import]')
  const [fbDl] = await Promise.all([a.waitForEvent('download'), a.click('button:has-text("Unduh template")')])
  ok(fbDl.suggestedFilename() === 'template-feedback-reseller.csv', 'template impor bisa diunduh')
  await a.setInputFiles('#fb-file', csvTmp); await a.waitForSelector('[data-testid=import-check]')
  const chk = await a.locator('[data-testid=import-check]').textContent()
  ok(chk.includes('2Siap diimpor') && chk.includes('1Cocok dgn reseller') && chk.includes('3Bermasalah'), 'pemeriksaan file CSV: 2 siap, 1 cocok reseller, 3 bermasalah')
  ok(chk.includes('Baris 4') && chk.includes('rating') && chk.includes('Baris 5') && chk.includes('Baris 6'), 'baris bermasalah dijelaskan per nomor baris')
  ok((await api('/api/feedback', { token: T })).data.summary.total === fb0 + 2, 'pemeriksaan belum menyimpan apa pun')
  await a.click('button:has-text("Impor 2 feedback")'); await a.waitForTimeout(1200)
  fbAll = (await api('/api/feedback', { token: T })).data
  const fbImp = fbAll.feedback.find(f => f.text.includes('level 2'))
  ok(fbAll.summary.total === fb0 + 4 && fbImp && fbImp.resellerId === fbRes.id && fbImp.date === '2026-11-25' && fbImp.rating === 5 && fbImp.text === 'Mozza Balado laris; pembeli minta "level 2" pedas', 'impor CSV: tanda kutip & titik koma di isi feedback terbaca benar, tertaut ke reseller')
  const fbImp2 = fbAll.feedback.find(f => f.resellerName === 'Warung Tanpa Akun')
  ok(fbImp2 && fbImp2.status === 'progress' && fbImp2.followUp === 'Dikirim ulang 5 pack' && fbImp2.source === 'Telepon', 'impor CSV: status, sumber & tindak lanjut ikut terbaca')
  // impor ulang → tidak dobel
  await a.click('button:has-text("Impor File")'); await a.waitForSelector('[data-testid=feedback-import]')
  await a.setInputFiles('#fb-file', csvTmp); await a.waitForSelector('[data-testid=import-check]')
  ok((await a.locator('[data-testid=import-check]').textContent()).includes('2Sudah ada') && (await a.locator('button:has-text("Impor")').last().isDisabled()), 'impor ulang file yang sama: dikenali sudah ada, tombol impor nonaktif')
  // impor Excel
  await a.setInputFiles('#fb-file', path.join(__dirname, 'fixtures/feedback.xlsx')); await a.waitForTimeout(300); await a.waitForSelector('[data-testid=import-check]:has-text("feedback.xlsx")', { timeout: 15000 })
  ok((await a.locator('[data-testid=import-check]').textContent()).includes('2Siap diimpor'), 'file Excel (.xlsx) terbaca: 2 siap diimpor')
  await a.click('button:has-text("Impor 2 feedback")'); await a.waitForTimeout(1200)
  fbAll = (await api('/api/feedback', { token: T })).data
  const fbX = fbAll.feedback.find(f => f.resellerName === 'Toko Excel Satu'), fbX2 = fbAll.feedback.find(f => f.resellerName === 'Toko Excel Dua')
  ok(fbX && fbX.date === '2026-11-20' && fbX.rating === 4 && fbX.category === 'Kemasan' && fbX.source === 'Kunjungan' && fbX2 && fbX2.category === 'Harga', 'impor Excel: tanggal, rating, kategori & sumber benar (judul kolom tidak baku dikenali)')
  // ringkasan & filter
  await a.reload(); await a.waitForSelector('[data-testid=feedback-kpis]'); await a.waitForTimeout(500)
  const fbS = fbAll.summary
  const fbKp = await a.locator('[data-testid=feedback-kpis] .kpi-v').allTextContents()
  ok(fbKp[0] === String(fbS.total) && fbKp[1] === fbS.avgRating.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 2 }) + ' / 5' && fbKp[2] === String(fbS.low) && fbKp[3] === String(fbS.open), `KPI = data API (total ${fbS.total}, rata-rata ${fbS.avgRating}, rendah ${fbS.low}, belum selesai ${fbS.open})`)
  await a.locator('select[aria-label="Filter kategori"]').selectOption('Harga'); await a.waitForTimeout(700)
  const fbHarga = (await api('/api/feedback?category=Harga', { token: T })).data.feedback.length
  ok((await a.locator('[data-testid=feedback-table] tbody tr').count()) === fbHarga && fbHarga >= 2, `filter kategori Harga: ${fbHarga} baris`)
  await a.locator('select[aria-label="Filter kategori"]').selectOption(''); await a.locator('select[aria-label=Periode]').selectOption('today'); await a.waitForTimeout(700)
  const fbToday = (await api(`/api/feedback?from=${today}&to=${today}`, { token: T })).data
  ok((await a.locator('[data-testid=feedback-table] tbody tr').count()) === fbToday.feedback.length && (await a.locator('[data-testid=feedback-kpis] .kpi-v').first().textContent()) === String(fbToday.summary.total), `periode Hari ini: ${fbToday.summary.total} feedback`)
  await a.locator('select[aria-label=Periode]').selectOption('all'); await a.waitForTimeout(700)
  // export
  const [fbEx] = await Promise.all([a.waitForEvent('download'), a.click('button:has-text("Export CSV")')])
  const exTxt = fs.readFileSync(await fbEx.path(), 'utf8')
  ok(fbEx.suggestedFilename() === `feedback-reseller-${today}.csv` && exTxt.split('\r\n').length === fbAll.feedback.length + 1 && exTxt.includes('"Mozza Balado laris; pembeli minta ""level 2"" pedas"') && exTxt.includes('Tindak Lanjut'), `Export CSV: ${fbAll.feedback.length} baris + judul, isi utuh`)
  // export PDF
  const { execFileSync } = require('child_process')
  const pdfText = (file) => { try { return execFileSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }) } catch { return null } }
  const [fbPdf] = await Promise.all([a.waitForEvent('download', { timeout: 20000 }), a.click('button:has-text("Export PDF")')])
  const pdfPath = await fbPdf.path(), pdfBuf = fs.readFileSync(pdfPath)
  ok(fbPdf.suggestedFilename() === `feedback-reseller-${today}.pdf` && pdfBuf.slice(0, 5).toString() === '%PDF-' && pdfBuf.length > 3000, `Export PDF: file PDF valid (${Math.round(pdfBuf.length / 1024)} KB)`)
  const pTxt = pdfText(pdfPath)
  if (pTxt !== null) {
    ok(pTxt.includes('Laporan Feedback Reseller') && pTxt.includes('Periode: Semua periode') && pTxt.includes(`Daftar feedback (${fbAll.feedback.length})`), 'PDF: judul, periode & jumlah feedback benar')
    ok(pTxt.includes('Toko Excel Satu') && pTxt.includes('level 2') && pTxt.includes('Dikirim ulang 5 pack') && pTxt.includes('Halaman 1 dari'), 'PDF: isi feedback, tindak lanjut & nomor halaman tercetak')
    ok(fbAll.feedback.every(f => pTxt.includes(f.resellerName.slice(0, 12))), 'PDF: semua pemberi feedback ada di laporan')
  }
  await a.locator('select[aria-label="Filter kategori"]').selectOption('Harga'); await a.waitForTimeout(700)
  const [fbPdf2] = await Promise.all([a.waitForEvent('download', { timeout: 20000 }), a.click('button:has-text("Export PDF")')])
  const pTxt2 = pdfText(await fbPdf2.path())
  if (pTxt2 !== null) ok(pTxt2.includes('Filter: kategori Harga') && pTxt2.includes(`Daftar feedback (${fbHarga})`) && !pTxt2.includes('Toko Excel Satu'), 'PDF mengikuti filter yang aktif (kategori Harga)')
  await a.locator('select[aria-label="Filter kategori"]').selectOption(''); await a.waitForTimeout(600)
  // teks panjang: dipotong di tabel, dibaca lewat panel
  const longFb = 'izin menyampaikan sedikit cerita dari pengalaman saya sebelumnya ya kak. sekitar 2 tahun lalu saat cimol bojot aa baru ada di bandung saya coba bawa ke bekasi sebagai reseller. waktu itu sop nya diberikan melalui ppt saja. '.repeat(6).trim()
  const lf = (await api('/api/feedback', { method: 'POST', token: T, body: { resellerName: 'Reseller Cerita Panjang', category: 'Pelayanan', text: longFb, source: 'WhatsApp' } })).data
  await a.reload(); await a.waitForSelector('[data-testid=feedback-table]')
  const lRow = a.locator('[data-testid=feedback-table] tbody tr', { hasText: 'Reseller Cerita Panjang' })
  const lBox = await lRow.boundingBox(), sBox = await a.locator('[data-testid=feedback-table] tbody tr', { hasText: 'Warung Tanpa Akun' }).boundingBox()
  ok(lBox.height < 140 && lBox.height < sBox.height + 90, `feedback ${longFb.length} karakter tidak lagi membuat baris tabel memanjang (tinggi ${Math.round(lBox.height)}px)`)
  ok((await lRow.locator('button:has-text("Baca selengkapnya")').count()) === 1 && (await a.locator('[data-testid=feedback-table] tbody tr', { hasText: 'Warung Tanpa Akun' }).locator('button:has-text("Baca selengkapnya")').count()) === 0, 'tombol "Baca selengkapnya" hanya muncul di teks panjang')
  await lRow.locator('button:has-text("Baca selengkapnya")').click(); await a.waitForSelector('[data-testid=feedback-read]')
  const rd = a.locator('[data-testid=feedback-read]')
  ok((await rd.locator('[data-testid=feedback-read-text] p').count()) >= 4 && (await rd.locator('[data-testid=feedback-read-text]').textContent()).replace(/\s+/g, '') === longFb.replace(/\s+/g, ''), 'panel baca: teks utuh, dipecah jadi beberapa paragraf')
  ok((await rd.textContent()).includes('Reseller Cerita Panjang') && (await rd.textContent()).includes('Pelayanan') && (await rd.textContent()).includes('Belum ada tindak lanjut'), 'panel baca: nama, kategori, status tindak lanjut tampil')
  await rd.locator('button:has-text("Ubah / isi tindak lanjut")').click(); await a.waitForSelector('[data-testid=feedback-form]')
  ok((await a.inputValue('textarea[aria-label="Isi feedback"]')) === longFb, 'dari panel baca bisa langsung ke form ubah, isi tidak berubah')
  await a.click('[data-testid=feedback-form] button:has-text("Batal")'); await a.waitForTimeout(400)
  await api('/api/feedback/' + lf.id, { method: 'DELETE', token: T })
  await a.reload(); await a.waitForSelector('[data-testid=feedback-table]')
  // impor PDF: laporan Export PDF (beberapa halaman, teks terpotong baris) dibaca kembali menjadi feedback yang sama
  const longTxt = 'Pembeli suka varian Mozza Balado tetapi minta kemasan lebih besar dan pengiriman lebih cepat ke luar kota karena sering telat'
  const pdfSeed = []
  for (let i = 0; i < 26; i++) pdfSeed.push((await api('/api/feedback', { method: 'POST', token: T, body: { resellerName: `Toko PDF ${String(i + 1).padStart(2, '0')}`, date: daysAgo(i % 9), category: ['Kemasan', 'Harga', 'Pengiriman', 'Pelayanan'][i % 4], rating: i % 6 ? (i % 5) + 1 : null, text: `Masukan ${i + 1}: ${longTxt}${i % 3 ? '' : ' — mohon ditindaklanjuti segera oleh tim.'}`, source: ['WhatsApp', 'Telepon', 'Kunjungan'][i % 3], status: ['new', 'progress', 'done'][i % 3], followUp: i % 2 ? `Sudah dihubungi PIC ke-${i}` : '' } })).data)
  await a.reload(); await a.waitForSelector('[data-testid=feedback-table]')
  await a.fill('input[placeholder^="Cari reseller"]', 'Toko PDF'); await a.waitForTimeout(400)
  const [rtPdf] = await Promise.all([a.waitForEvent('download', { timeout: 20000 }), a.click('button:has-text("Export PDF")')])
  const rtPath = path.join(os.tmpdir(), 'feedback-roundtrip.pdf'); await rtPdf.saveAs(rtPath)
  await a.fill('input[placeholder^="Cari reseller"]', '')
  for (const f of pdfSeed) await api('/api/feedback/' + f.id, { method: 'DELETE', token: T })
  const beforePdf = (await api('/api/feedback', { token: T })).data.summary.total
  await a.click('button:has-text("Impor File")'); await a.waitForSelector('[data-testid=feedback-import]')
  await a.setInputFiles('#fb-file', rtPath); await a.waitForSelector('[data-testid=import-check]', { timeout: 30000 })
  const chkPdf = await a.locator('[data-testid=import-check]').textContent()
  ok(chkPdf.includes('26Siap diimpor') && chkPdf.includes('0Bermasalah'), 'impor PDF: 26 baris tabel terbaca dari PDF beberapa halaman')
  await a.click('button:has-text("Impor 26 feedback")'); await a.waitForTimeout(1500)
  const afterPdf = (await api('/api/feedback', { token: T })).data
  const back = afterPdf.feedback.filter(f => f.resellerName.startsWith('Toko PDF'))
  const same = pdfSeed.every(o => { const n = back.find(x => x.resellerName === o.resellerName); return n && n.date === o.date && n.category === o.category && n.rating === o.rating && n.text === o.text.replace('—', '-') && n.source === o.source && n.status === o.status && n.followUp === o.followUp })
  ok(afterPdf.summary.total === beforePdf + 26 && back.length === 26 && same, 'impor PDF: tanggal, kategori, rating, isi (multi-baris), sumber, status & tindak lanjut kembali persis')
  if (!same) { const o = pdfSeed.find(o => { const n = back.find(x => x.resellerName === o.resellerName); return !n || n.text !== o.text.replace('—', '-') || n.followUp !== o.followUp || n.rating !== o.rating }); console.log('   beda:', JSON.stringify(o), '\n   jadi:', JSON.stringify(back.find(x => x.resellerName === o.resellerName))) }
  // PDF tanpa tabel feedback → pesan jelas
  await a.click('button:has-text("Impor File")'); await a.waitForSelector('[data-testid=feedback-import]')
  const invPath = path.join(os.tmpdir(), 'bukan-feedback.pdf'); await a.context().newPage().then(async pg => { await pg.setContent('<h1>Surat biasa</h1><p>Tidak ada tabel di sini.</p>'); await pg.pdf({ path: invPath }); await pg.close() })
  await a.setInputFiles('#fb-file', invPath); await a.waitForSelector('[data-testid=feedback-import] [role=alert]', { timeout: 30000 })
  ok((await a.locator('[data-testid=feedback-import] [role=alert]').textContent()).includes('Tabel feedback tidak ditemukan'), 'PDF tanpa tabel feedback ditolak dengan pesan yang jelas')
  // PDF tabel dari sumber lain (HTML → PDF, judul kolom tidak baku)
  const extPath = path.join(os.tmpdir(), 'tabel-lain.pdf')
  await a.context().newPage().then(async pg => { await pg.setContent(`<style>td,th{border:1px solid #999;padding:6px;font:12px Arial;vertical-align:top}table{border-collapse:collapse;width:100%}</style><h2>Rekap Masukan Mitra</h2><table><tr><th>Tgl</th><th>Nama Toko</th><th>Topik</th><th>Skor</th><th>Saran</th></tr><tr><td>20/11/2026</td><td>Mitra PDF Luar A</td><td>Harga</td><td>3</td><td>Minta harga khusus untuk pembelian di atas 100 pack per bulan supaya margin jual kembali lebih longgar</td></tr><tr><td>21/11/2026</td><td>Mitra PDF Luar B</td><td>Pengiriman</td><td>5</td><td>Pengiriman cepat</td></tr></table>`); await pg.pdf({ path: extPath, format: 'A4' }); await pg.close() })
  await a.setInputFiles('#fb-file', extPath); await a.waitForSelector('[data-testid=import-check]:has-text("tabel-lain.pdf")', { timeout: 30000 })
  ok((await a.locator('[data-testid=import-check]').textContent()).includes('2Siap diimpor'), 'PDF tabel dari sumber lain (judul kolom Tgl/Nama Toko/Topik/Skor/Saran) terbaca: 2 baris')
  await a.click('button:has-text("Impor 2 feedback")'); await a.waitForTimeout(1200)
  const extA = (await api('/api/feedback', { token: T })).data.feedback.find(f => f.resellerName === 'Mitra PDF Luar A')
  ok(extA && extA.date === '2026-11-20' && extA.rating === 3 && extA.category === 'Harga' && extA.text.startsWith('Minta harga khusus') && extA.text.endsWith('lebih longgar'), 'PDF sumber lain: isi panjang yang terpotong baris tersambung utuh')
  for (const f of (await api('/api/feedback', { token: T })).data.feedback.filter(f => /^(Toko PDF|Mitra PDF)/.test(f.resellerName))) await api('/api/feedback/' + f.id, { method: 'DELETE', token: T })
  fbAll = (await api('/api/feedback', { token: T })).data
  await a.reload(); await a.waitForSelector('[data-testid=feedback-kpis]'); await a.waitForTimeout(400)
  // hak akses
  await nav(g, 'Feedback Reseller'); await g.waitForSelector('[data-testid=feedback-kpis]')
  ok((await g.locator('button:has-text("+ Feedback")').count()) === 0 && (await g.locator('button:has-text("Impor File")').count()) === 0 && (await g.locator('button:has-text("Export CSV")').count()) === 1 && (await g.locator('[data-testid=feedback-table] select').count()) === 0, 'Gudang: hanya lihat & export, tidak bisa menambah/impor/ubah')
  ok((await api('/api/feedback', { method: 'POST', token: TGD, body: { resellerName: 'x', text: 'y' } })).status === 403, 'API menolak Gudang menambah feedback')
  // hapus
  await a.locator('[data-testid=feedback-table] tbody tr', { hasText: 'Calon Reseller Garut' }).locator('button:has-text("Hapus")').click()
  await a.click('button:has-text("Ya, hapus")'); await a.waitForTimeout(900)
  ok(!(await api('/api/feedback', { token: T })).data.feedback.some(f => f.resellerName === 'Calon Reseller Garut'), 'hapus feedback (dengan konfirmasi)')
  await api('/api/resellers/' + fbRes.id, { method: 'DELETE', token: T })
  const fbKeep = (await api('/api/feedback', { token: T })).data.feedback.find(f => f.id === fbNew.id)
  ok(fbKeep && !fbKeep.linked && fbKeep.resellerName === 'Toko Feedback E2E', 'reseller dihapus: feedback-nya tetap tersimpan')

  // ================= MEETING DIREKSI =================
  sec('Meeting direksi')
  await a.goto(U); await a.waitForSelector('text=Reseller Dashboard'); await nav(a, 'Meeting Direksi'); await a.waitForSelector('[data-testid=meeting-kpis]')
  const mFrom = today.slice(0, 8) + '01'
  const mq = `from=${mFrom}&to=${today}`
  const mDash = (await api('/api/dashboard?' + mq, { token: T })).data, mOrd = (await api('/api/orders?' + mq, { token: T })).data, mFb = (await api('/api/feedback?' + mq, { token: T })).data
  const rpS = (n) => n >= 1e9 ? 'Rp' + (n / 1e9).toLocaleString('id-ID', { maximumFractionDigits: 2 }) + ' M' : n >= 1e6 ? 'Rp' + (n / 1e6).toLocaleString('id-ID', { maximumFractionDigits: 1 }) + ' jt' : rp(n)
  const mK = await a.locator('[data-testid=meeting-kpis] [data-final]').evaluateAll(els => els.map(e => e.dataset.final))
  ok((await a.locator('select[aria-label=Periode]').inputValue()) === 'month' && (await a.locator('select[aria-label=Periode] option[value=all]').count()) === 0, 'bawaan periode Bulan ini; "Semua periode" tidak tersedia (butuh pembanding)')
  ok(mK[0] === rpS(mDash.kpi.revenue) && mK[1] === String(mDash.kpi.orders) && mK[2] === mDash.kpi.packs.toLocaleString('id-ID') && mK[3] === String(mDash.kpi.buyersInPeriod), `slide 1: KPI = data dashboard (${mK.join(' · ')})`)
  const s1 = await a.locator('[data-testid=slide-1]').textContent()
  ok(s1.includes('Pembanding:') && (await a.locator('[data-testid=meeting-insights] li').count()) >= 3, 'slide 1: periode pembanding & sorotan otomatis tampil')
  ok(!mOrd.products[0] || s1.includes('Produk terlaris: ' + mOrd.products[0].product), 'sorotan menyebut produk terlaris yang benar')
  ok((await a.locator('.meeting-slide:visible').count()) === 1 && (await a.locator('[data-testid=slide-pos]').textContent()) === '1 / 7', 'mode slide: hanya 1 slide tampil (1 / 7)')
  await a.keyboard.press('ArrowRight'); await a.waitForTimeout(200)
  ok((await a.locator('[data-testid=slide-2]').isVisible()) && !(await a.locator('[data-testid=slide-1]').isVisible()) && (await a.locator('[data-testid=slide-2] .bar-col').count()) === 12, 'panah kanan → slide 2: grafik 12 bulan')
  await a.click('button[aria-label="Slide berikutnya"]'); await a.click('button[aria-label="Slide berikutnya"]'); await a.waitForTimeout(200)
  const s4 = await a.locator('[data-testid=slide-4]').textContent()
  ok((await a.locator('[data-testid=slide-pos]').textContent()) === '4 / 7' && mDash.top.slice(0, 5).every(r => s4.includes(r.name)) && mOrd.products.slice(0, 8).every(p => s4.includes(p.product)), 'slide 4: top reseller & produk sesuai data')
  await a.click('button[aria-label="Slide 6"]'); await a.waitForTimeout(200)
  ok((await a.locator('[data-testid=slide-6]').textContent()).includes(mFb.summary.total ? String(mFb.summary.total) : 'Belum ada feedback'), `slide 6: ringkasan feedback (${mFb.summary.total})`)
  await a.keyboard.press('End'); await a.waitForSelector('[data-testid=meeting-notes]')
  await a.fill('#mn-highlights', 'Revenue reseller tumbuh'); await a.fill('#mn-decisions', 'Tambah 2 PIC area Jabar')
  await a.keyboard.press('ArrowLeft'); await a.waitForTimeout(150)
  ok((await a.locator('[data-testid=slide-pos]').textContent()) === '7 / 7', 'mengetik catatan tidak memindahkan slide')
  await a.click('button:has-text("Simpan Catatan")'); await a.waitForTimeout(700)
  const mN = (await api('/api/meeting-notes?' + mq, { token: T })).data
  ok(mN.highlights === 'Revenue reseller tumbuh' && mN.decisions === 'Tambah 2 PIC area Jabar', 'catatan meeting tersimpan per periode')
  await a.reload(); await a.waitForSelector('[data-testid=meeting-kpis]'); await a.keyboard.press('End'); await a.waitForSelector('#mn-highlights')
  ok((await a.inputValue('#mn-highlights')) === 'Revenue reseller tumbuh', 'catatan muncul lagi saat dibuka ulang')
  await a.locator('select[aria-label=Periode]').selectOption('lastmonth'); await a.waitForTimeout(900)
  ok((await a.locator('[data-testid=slide-pos]').textContent()) === '1 / 7' && a.url().includes('p=lastmonth'), 'ganti periode → kembali ke slide 1, tersimpan di alamat')
  await a.keyboard.press('End'); await a.waitForSelector('#mn-highlights')
  ok((await a.inputValue('#mn-highlights')) === '', 'periode lain punya catatan sendiri (kosong)')
  await a.click('button:has-text("Lihat semua")'); await a.waitForTimeout(200)
  ok((await a.locator('.meeting-slide:visible').count()) === 7, 'Lihat semua: 7 slide tampil berurutan')
  await a.emulateMedia({ media: 'print' })
  ok((await a.locator('.meeting-slide:visible').count()) === 7 && !(await a.locator('button:has-text("Cetak / Simpan PDF")').isVisible()), 'mode cetak: semua slide keluar, tombol disembunyikan')
  await a.emulateMedia({ media: 'screen' })
  await nav(vw, 'Meeting Direksi').catch(() => {}); await vw.goto(U + '/meeting'); await vw.waitForSelector('[data-testid=meeting-kpis]'); await vw.keyboard.press('End'); await vw.waitForSelector('[data-testid=meeting-notes]')
  ok((await vw.locator('#mn-highlights').count()) === 0 && (await vw.locator('button:has-text("Simpan Catatan")').count()) === 0, 'Viewer (direksi) bisa membuka meeting, catatan hanya-baca')
  await a.click('a:has-text("Kembali")'); await a.waitForSelector('text=Reseller Dashboard')

  // ================= POP-UP "YANG BARU" =================
  sec('Pop-up Yang baru')
  const firstAdmin = popLog['admin@crk.local'][0]
  ok(firstAdmin && firstAdmin.title.startsWith('Yang baru di') && firstAdmin.items >= 1, `pop-up "Yang baru" muncul saat admin pertama kali masuk (${firstAdmin ? firstAdmin.items : 0} pembaruan)`)
  const firstSeen = Object.entries(popLog).filter(([, v]) => v[0]).map(([k]) => k), neverSeen = Object.entries(popLog).filter(([, v]) => !v[0]).map(([k]) => k)
  ok(neverSeen.length === 0, `setiap akun melihat pop-up di login pertamanya (${firstSeen.length} akun${neverSeen.length ? '; TIDAK muncul: ' + neverSeen.join(', ') : ''})`)
  ok(popLog['admin@crk.local'].slice(1).every(x => x === null), 'setelah "Sudah dibaca", pop-up tidak muncul lagi di login berikutnya')
  const pu = await newPage(b)
  const puMail = 'popup' + Date.now() + '@citarasakuliner.com'
  await api('/api/users', { method: 'POST', token: T, body: { email: puMail, name: 'Uji Popup', role: 'cs', password: 'popup12345' } })
  await pu.goto(U); await pu.fill('input[type=email]', puMail); await pu.fill('input[type=password]', 'popup12345'); await pu.click('button:has-text("Masuk")')
  await pu.waitForSelector('.crkn-popup', { timeout: 6000 })
  ok(await pu.locator('.crkn-popup').isVisible(), 'akun baru: pop-up muncul otomatis setelah masuk')
  await pu.click('.crkn-popup button:has-text("Ingatkan saat masuk berikutnya")'); await pu.waitForTimeout(500)
  ok((await pu.locator('.crkn-ov').count()) === 0, '"Ingatkan saat masuk berikutnya" menutup pop-up')
  await pu.click('text=Keluar'); await pu.waitForSelector('input[type=email]')
  await pu.fill('input[type=email]', puMail); await pu.fill('input[type=password]', 'popup12345'); await pu.click('button:has-text("Masuk")')
  ok(await pu.waitForSelector('.crkn-popup', { timeout: 6000 }).then(() => true).catch(() => false), 'belum dibaca → pop-up muncul lagi saat masuk berikutnya')
  await pu.click('.crkn-popup button:has-text("Sudah dibaca")'); await pu.waitForTimeout(600)
  await pu.reload(); await pu.waitForSelector('text=Reseller Dashboard'); await pu.waitForTimeout(2500)
  ok((await pu.locator('.crkn-ov').count()) === 0, 'sudah dibaca → tidak muncul lagi setelah halaman dimuat ulang')

  // ================= DATA CONTOH & HAPUS SEMUA (paling akhir: menghapus data) =================
  sec('Pengaman data contoh & hapus semua')
  // Di production (tanpa ALLOW_DEMO_DATA) server mengirim canSeed=false bila sudah ada reseller → tombol disembunyikan.
  await a.route('**/api/meta', async r => { const res = await r.fetch(); const j = await res.json(); j.canSeed = false; await r.fulfill({ response: res, json: j }) })
  await a.goto(U + '/pengaturan'); await a.waitForSelector('[data-testid=data-card]')
  ok((await a.locator('button:has-text("Isi Data Contoh")').count()) === 0 && (await a.locator('[data-testid=data-card]').textContent()).includes('hanya bisa diisi saat aplikasi masih kosong'), 'sudah ada data → tombol "Isi Data Contoh" disembunyikan + penjelasan')
  await a.unroute('**/api/meta')
  const nBefore = (await api('/api/resellers', { token: T })).data.length
  ok((await api('/api/admin/wipe', { method: 'POST', token: T, body: {} })).status === 422 && (await api('/api/admin/wipe', { method: 'POST', token: T, body: { confirm: 'HAPUS SEMUA', password: 'salah' } })).status === 403, 'API hapus semua menolak tanpa frasa / kata sandi salah')
  await a.click('button:has-text("Hapus Semua Data…")'); await a.waitForSelector('[data-testid=wipe-form]')
  const wipeBtn = a.locator('[data-testid=wipe-form] button:has-text("Hapus semua data")')
  ok((await a.locator('[data-testid=wipe-form]').textContent()).includes(`Hapus ${nBefore} reseller`) && await wipeBtn.isDisabled(), `form konfirmasi menyebut ${nBefore} reseller; tombol terkunci sebelum diisi`)
  await a.fill('#wipe-confirm', 'hapus'); await a.fill('#wipe-pass', 'admin123')
  ok(await wipeBtn.isDisabled(), 'frasa salah → tombol tetap terkunci')
  await a.fill('#wipe-confirm', 'HAPUS SEMUA'); await a.fill('#wipe-pass', 'bukan-sandi'); await wipeBtn.click(); await a.waitForTimeout(700)
  ok((await toast(a)).includes('Kata sandi salah') && (await api('/api/resellers', { token: T })).data.length === nBefore, 'kata sandi salah → ditolak, data utuh')
  await a.fill('#wipe-pass', 'admin123'); await wipeBtn.click(); await a.waitForTimeout(1200)
  const after = { r: (await api('/api/resellers', { token: T })).data.length, o: (await api('/api/orders', { token: T })).data.orders.length, f: (await api('/api/feedback', { token: T })).data.feedback.length, u: (await api('/api/users', { token: T })).data.length }
  ok(after.r === 0 && after.o === 0 && after.f === 0 && after.u > 1, 'frasa + kata sandi benar → reseller, pesanan, feedback terhapus; akun pengguna tetap ada')
  ok((await a.locator('[data-testid=wipe-form]').count()) === 0 && (await a.locator('button:has-text("Hapus Semua Data…")').count()) === 0 && (await a.locator('button:has-text("Isi Data Contoh")').count()) === 1, 'setelah kosong: tombol hapus hilang, "Isi Data Contoh" muncul lagi')

  // ================= RINGKASAN =================
  await b.close()
  const fail = results.filter(r => !r.pass)
  console.log(`\n==== HASIL: ${results.length - fail.length}/${results.length} lolos, ${fail.length} gagal, ${errors.length} error JS ====`)
  fail.forEach(f => console.log(`GAGAL [${f.section}] ${f.msg} ${f.detail}`))
  errors.forEach(e => console.log('ERROR ' + e))
  process.exit(fail.length || errors.length ? 1 : 0)
})().catch(e => { console.log('CRASH di bagian "' + section + '": ' + e.message); process.exit(2) })
