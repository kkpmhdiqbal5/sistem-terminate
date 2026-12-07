/*****************************************************************
 * GrupMasuk.gs  -  file BARU di Apps Script (nama bebas: GrupMasuk)
 * Mengambil data otomatis dari grup WhatsApp (lewat webhook Fonnte):
 *   1) laporan teks / foto + caption "Nama : ... CID : ..." -> sheet sesuai (sudah diambil / kunjungan / lanjut berlanganan)
 *   2) file .docx -> sheet Full Data atau target (nama file mengandung "target" -> target)
 * Hanya data POP / OLT PERBAUNGAN dan PANTAI CERMIN. Grup sumber dipilih di pop-up kirim laporan (tombol 📥).
 * Butuh Terminate.gs, ChatClient.gs, ChatBaru.gs terbaru.
 *****************************************************************/

const GM_MAKS_HARI = 0;   // batas data yang diambil otomatis dari grup per hari (laporan + baris DOCX); 0 = tanpa batas
function gmSisa_() { return GM_MAKS_HARI ? Math.max(0, GM_MAKS_HARI - (Number(PropertiesService.getScriptProperties().getProperty('GRUP_' + tmIso_(new Date()))) || 0)) : 1e9; }
function gmPakai_() { const p = PropertiesService.getScriptProperties(), k = 'GRUP_' + tmIso_(new Date()); p.setProperty(k, String((Number(p.getProperty(k)) || 0) + 1)); }

function gmSumber_(grup) {
  const g = String(grup || '').toLowerCase();
  return !!g && ccTujuanList_().some(x => x.sumber && String(x.nomor).toLowerCase() === g);
}

// tugas grup: SEMUA (default) | TERMINATE (laporan pengambilan perangkat + DOCX) | CLIENT (laporan Instalasi & MT teknisi)
function gmTugas_(grup) {
  const g = String(grup || '').toLowerCase(), x = ccTujuanList_().filter(y => y.sumber && String(y.nomor).toLowerCase() === g)[0];
  return x && x.tugas || 'SEMUA';
}

/* ---------- baca laporan teks ---------- */
function gmParse_(teks) {
  const lines = String(teks || '').replace(/[‎‏‪-‮]/g, '').split(/\r?\n/);
  const tglm = String(teks).match(/(\d{1,2})\s*[,.]?\s*(Januari|Februari|Maret|April|Mei|Juni|Juli|Agustus|September|Oktober|November|Desember)\s*[,.]?\s*(\d{4})/i);
  const tanggal = tglm ? tmTglParse_(tglm[1] + ' ' + tglm[2] + ' ' + tglm[3]) : '';
  const popHead = tmPopKode_(lines.slice(0, 4).join(' '));            // judul laporan menyebut Perbaungan / Pantai Cermin
  const out = []; let jenis = '', cur = null, abaikan = false;
  const tutup = () => { if (cur && (cur.cid || cur.sn || cur.psn)) out.push(cur); cur = null; };
  lines.forEach(raw => {
    const t = raw.replace(/\*/g, '').trim();
    if (!t) { abaikan = false; return; }
    const kv = /^(?:\d+\s*[.)]\s*)?([A-Za-z\/\- ]{2,12}?)\s*[:：]\s*(.*)$/.exec(t);
    if (!kv) {                                                      // judul bagian
      const u = t.toUpperCase();
      if (/MASIH ?(MAU )?LANJUT/.test(u) && /TIDAK ADA ?DI ?RUMAH/.test(u)) { tutup(); jenis = ''; abaikan = false; return; }   // judul gabungan: jenis ditentukan dari Ket tiap data
      if (/BERHENTI BERLANGGANAN|PERANGKAT SUDAH (DIJEMPUT|DIAMBIL)/.test(u)) { tutup(); jenis = 'TERMINATE'; abaikan = false; return; }
      if (/LANJUT BERLANGGANAN|MASIH ?(MAU )?LANJUT/.test(u)) { tutup(); jenis = 'LANJUT'; abaikan = false; return; }
      if (/TIDAK ADA ?DI ?RUMAH/.test(u)) { tutup(); jenis = 'KUNJUNGAN'; abaikan = false; return; }
      return;                                                       // baris nama TS/TIM dan lainnya diabaikan
    }
    const k = tmNorm_(kv[1]), v = kv[2].trim();
    if (k === 'NAMA' || k === 'AN') { tutup(); cur = { jenis: jenis, nama: v, cid: '', odp: '', sn: '', psn: '', ket: '', tanggal: tanggal, pop: popHead }; abaikan = false; return; }
    if (!cur) return;
    if (k === 'TS' || k === 'TIM') { abaikan = true; return; }
    if (abaikan) return;
    if (k === 'CID') cur.cid = v.replace(/\D/g, '');
    else if (k === 'ODP') cur.odp = v === '-' ? '' : v;
    else if (k === 'SN') cur.sn = v === '-' ? '' : v;
    else if (k === 'PSN') cur.psn = v === '-' ? '' : v;
    else if (k === 'KET') cur.ket = v;
  });
  tutup();
  out.forEach(x => {                                                // jenis bila tidak ada judul bagian (caption foto)
    if (x.jenis) return;
    const k = x.ket.toLowerCase();
    x.jenis = (x.sn || x.psn) ? (/diambil|dicabut|port/.test(k) ? 'TERMINATE' : '') : /tidak ada ?di ?rumah/.test(k) ? 'KUNJUNGAN' : /lanjut/.test(k) ? 'LANJUT' : '';
  });
  return out.filter(x => x.jenis);
}

/* ---------- cari POP dari data yang sudah ada ---------- */
// cari SN / P-SN untuk sebuah CID dari sheet yang sudah ada (Baris 1, Baris 2, Instalasi, MT, Full Data, target)
function gmSnDariCid_(cid) {
  const c = tmCidDigit_(cid), sheets = [TM.SH.B1, TM.SH.B2, TM.SH.INSTALASI, TM.SH.MT, TM.SH.FULL, TM.SH.TARGET];
  if (!c) return { sn: '', psn: '' };
  for (let i = 0; i < sheets.length; i++) {
    let rows = []; try { rows = tmRead_(sheets[i]); } catch (e) { rows = []; }
    const r = rows.filter(r => tmCidDigit_(r.CID) === c && (String(r.SN || '').trim() || String(r.PSN || '').trim())).pop();
    if (r) return { sn: String(r.SN || '').trim(), psn: String(r.PSN || '').trim() };
  }
  return { sn: '', psn: '' };
}
function gmPopCari_(x) {
  let p = tmPop_(x.odp) || tmPop_(x.pop || '');
  if (p) return { pop: p };
  const cid = tmNorm_(x.cid), sn = tmNorm_(x.sn), psn = tmNorm_(x.psn);
  const sheets = [TM.SH.B1, TM.SH.B2, TM.SH.FULL, TM.SH.TARGET, TM.SH.INSTALASI, TM.SH.MT, TM.SH.LOG];
  for (let i = 0; i < sheets.length; i++) {
    const r = tmRead_(sheets[i]).filter(r => (cid && tmNorm_(r.CID) === cid) || (sn && (tmNorm_(r.SN) === sn || tmNorm_(r.PSN) === sn)) || (psn && (tmNorm_(r.SN) === psn || tmNorm_(r.PSN) === psn)))
      .filter(r => tmPop_(r.POP) || tmPop_(r.ODP))[0];
    if (r) return { pop: tmPop_(r.POP) || tmPop_(r.ODP), nama: String(r.NAMA || '').trim(), cid: String(r.CID || '').trim(), odp: tmOdpAkhir_(String(r.ODP || '')) };
  }
  return { pop: '' };
}
// POP resmi (Perbaungan / Pantai Cermin) dari data lain yang ODP-nya sama; dipakai bila POP dari peta ODP (KMZ) hanya nama umum
let GM_PODP = null;                                   // peta nama ODP -> POP resmi, dibangun sekali per eksekusi
function gmPopDariOdp_(odp) {
  const o = tmNorm_(tmOdpAkhir_(odp)); if (!o) return '';
  if (!GM_PODP) {
    GM_PODP = {};
    [TM.SH.TARGET, TM.SH.FULL, TM.SH.LOG, TM.SH.MT, TM.SH.INSTALASI].forEach(n => {     // yang terakhir (paling baru) menimpa
      let rows = []; try { rows = tmRead_(n); } catch (e) { rows = []; }
      rows.forEach(r => { const k = tmNorm_(tmOdpAkhir_(r.ODP)), p = tmPopKode_(r.POP); if (k && p) GM_PODP[k] = p; });
    });
  }
  return GM_PODP[o] || '';
}
let GM_FOTO_GALAT = '';
const GM_FOTO_FOLDER = '17sfkyFqfRO_T9sF7HU2Su6vUz9DR3TXp';        // folder Drive "foto wa" (bisa diganti lewat properti skrip FOTO_FOLDER_ID)
function gmFoto_(url) {
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) { GM_FOTO_GALAT = 'unduh foto gagal, kode ' + res.getResponseCode() + ' (cek PUBLIC_URL gateway)'; return ''; }
    const blob = res.getBlob(); if (blob.getBytes().length > 12 * 1024 * 1024) { GM_FOTO_GALAT = 'foto lebih dari 12 MB'; return ''; }
    blob.setName('GRUP_' + Utilities.formatDate(new Date(), TM.TZ, 'yyyyMMdd_HHmmss') + '.jpg');
    try {
      let folder; try { folder = DriveApp.getFolderById(ccProp_('FOTO_FOLDER_ID') || GM_FOTO_FOLDER); } catch (e) { folder = tmFolderFoto_('foto prangkat'); }
      const f = folder.createFile(blob);
      try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (eBagi) { Logger.log('setSharing foto: ' + eBagi.message); }   // folder sudah publik / dibatasi: file tetap tersimpan
      return f.getUrl();
    } catch (eDrive) {                                          // Drive ditolak: simpan lewat imgbb (sama seperti foto lapangan) supaya foto tetap masuk data
      GM_FOTO_GALAT = 'Drive: ' + eDrive.message;
      try { const u = typeof uploadToImgbb === 'function' ? uploadToImgbb(Utilities.base64Encode(blob.getBytes())) : ''; if (/^https?:\/\//.test(u)) { GM_FOTO_GALAT = ''; return u; } } catch (eImg) { GM_FOTO_GALAT += ' | imgbb: ' + eImg.message; }
      return '';
    }
  } catch (e) { GM_FOTO_GALAT = e.message; Logger.log('foto grup: ' + e.message); return ''; }
}

/* ---------- simpan ke sheet yang sesuai (sama dengan input tim terminate) ---------- */
function gmProses_(items, fotoUrl, opt) {
  opt = opt || {};
  const h = { masuk: 0, dobel: 0, bukanPop: 0, tidakLengkap: 0, batas: 0 };
  const foto = opt.langsung ? (fotoUrl || '') : (fotoUrl ? gmFoto_(fotoUrl) : '');   // langsung = tautan foto sudah di Drive
  const logRows = tmRead_(TM.SH.LOG);                       // dibaca sekali (cepat untuk impor ratusan data)
  items.forEach(x => {
    if (gmSisa_() < 1) { h.batas++; return; }
    const info = gmPopCari_(x);
    if (x.jenis === 'TERMINATE') {                          // sudah dilaporkan (siapa pun): keluar dari Full Data, target, kunjungan & status Chat Client, walau laporannya dobel / POP tak dikenal
      try {
        let c0 = x.cid || info.cid || '';
        const sn0 = tmCleanCode_(x.sn), ps0 = tmCleanCode_(x.psn);
        if (!c0 && (sn0 || ps0)) { const f = tmLookup_(sn0, ps0); if (f && f.found && f.CID) c0 = f.CID; }
        if (c0 || sn0 || ps0) {
          tmHapusAntrian_({ CID: c0, SN: sn0, PSN: ps0 });
          if (c0) { tmHapusCid_(TM.SH.KUNJUNGAN, c0); tmHapusCid_(TM.SH.LANJUT, c0); if (typeof ccStatusChatCid_ === 'function') ccStatusChatCid_(c0, 'BERHENTI_DILAPOR'); if (!x.cid) x.cid = c0; }
        }
      } catch (eB) { Logger.log('bersihkan antrian: ' + eB.message); }
    }
    if (!info.pop) { h.bukanPop++; return; }
    if (info.pop && !tmPopKode_(info.pop)) info.pop = gmPopDariOdp_(x.odp || info.odp) || info.pop;
    if (!x.nama && info.nama) x.nama = info.nama;
    if (!x.cid && info.cid) x.cid = info.cid;
    if (x.cariSn && x.jenis === 'TERMINATE' && x.cid && !x.sn && !x.psn) { const s = gmSnDariCid_(x.cid); x.sn = s.sn; x.psn = s.psn; }   // laporan tanpa SN: lengkapi dari data yang sudah ada
    if (!x.cid || (x.jenis !== 'TERMINATE' && !x.nama)) { h.tidakLengkap++; return; }
    const tgl = x.tanggal || tmIso_(new Date());
    const dobel = logRows.some(r => r.JENIS === x.jenis && (x.jenis === 'TERMINATE'
      ? (tmNorm_(r.CID) === tmNorm_(x.cid) || (x.sn && tmNorm_(r.SN) === tmNorm_(x.sn)) || (x.psn && tmNorm_(r.PSN) === tmNorm_(x.psn)))
      : (tmNorm_(r.CID) === tmNorm_(x.cid) && tmIso_(r.WAKTU) === tgl)));
    if (dobel) { h.dobel++; return; }
    const sekarang = tgl === tmIso_(new Date()), waktu = sekarang ? new Date() : new Date(tgl + 'T12:00:00+07:00');
    const T = x.jenis === 'TERMINATE';
    const rec = { ID: Utilities.getUuid().substring(0, 8).toUpperCase(), WAKTU: waktu, TANGGAL: tmTglIndo_(tgl), ADMIN: opt.admin || 'GRUP WA', TIM: opt.admin || 'GRUP WA', JENIS: x.jenis,
      NAMA: x.nama, CID: x.cid, ODP: T ? tmOdpAkhir_(x.odp || info.odp || '') : '', POP: T ? (tmPopKode_(info.pop) || tmPopKode_(x.pop) || '') : '', SN: T ? tmCleanCode_(x.sn) : '', PSN: T ? tmCleanCode_(x.psn) : '',
      KET: x.ket || TM.KET[x.jenis], VERIF: opt.verif || 'DARI GRUP WA', SUMBER: opt.sumber || 'GRUP_WA', FOTO: foto };
    let bersih = 0;
    try {
      if (T) {
        const cari = tmLookup_(rec.SN, rec.PSN);
        bersih += tmHapusAntrian_(rec) + tmHapusCid_(TM.SH.KUNJUNGAN, rec.CID) + tmHapusCid_(TM.SH.LANJUT, rec.CID);
        tmTandaiDiambil_([rec]);
        if (cari.found && cari.sheet === TM.SH.B1) { try { tmPindahB1_(rec.SN, rec.PSN, rec); } catch (e) { /* abaikan */ } }
        tmHapusCid_(TM.SH.B1, rec.CID); tmHapusCid_(TM.SH.B3, rec.CID);
        if (typeof ccStatusChatCid_ === 'function') ccStatusChatCid_(rec.CID, 'BERHENTI_DILAPOR');
      } else {
        bersih += tmHapusAntrian_(rec);
        if (x.jenis === 'LANJUT') { bersih += tmHapusCid_(TM.SH.B1, rec.CID) + tmHapusCid_(TM.SH.KUNJUNGAN, rec.CID) + tmHapusCid_(TM.SH.B3, rec.CID); if (typeof ccStatusChatCid_ === 'function') ccStatusChatCid_(rec.CID, 'LANJUT_DILAPOR'); }     // sudah dilaporkan: keluar dari Baris 3
      }
    } catch (e) { rec.VERIF += ' | GAGAL BERSIHKAN ANTRIAN'; }
    const kerja = Object.assign({}, rec); delete kerja.JENIS;
    const tujuan = T ? [TM.SH.TERMINATE] : x.jenis === 'KUNJUNGAN' ? [TM.SH.KUNJUNGAN] : [TM.SH.LANJUT, TM.SH.TERMINATE];
    tujuan.forEach(nm => { try { tmUpsertCid_(nm, TM_LOG_KEYS, kerja); } catch (e) { Logger.log('upsert ' + nm + ': ' + e.message); } });
    tmAppendObj_(tmSheetEnsure_(TM.SH.LOG, TM_LOG_KEYS), rec); logRows.push(rec);
    h.masuk++; gmPakai_();
  });
  return h;
}
function gmRingkas_(h) { return h.masuk + ' masuk, ' + h.dobel + ' dobel, ' + h.bukanPop + ' bukan Perbaungan/Pantai Cermin (atau POP tidak ketahuan), ' + h.tidakLengkap + ' tidak lengkap' + (h.batas ? ', ' + h.batas + ' DITUNDA (batas ' + GM_MAKS_HARI + ' data per hari tercapai)' : ''); }

/* ---------- file DOCX -> Full Data / target ---------- */
function gmDocx_(url, namaFile) {
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return { err: 'file tidak bisa diunduh (HTTP ' + res.getResponseCode() + ')' };
  const blob = res.getBlob().setContentType('application/zip');
  let xml = '';
  Utilities.unzip(blob).forEach(f => { if (f.getName() === 'word/document.xml') xml = f.getDataAsString('UTF-8'); });
  if (!xml) return { err: 'bukan file DOCX yang valid' };
  const W = XmlService.getNamespace('w', 'http://schemas.openxmlformats.org/wordprocessingml/2006/main');
  const teksDari = el => { let s = ''; (function walk(e) { e.getChildren().forEach(c => { const n = c.getName(); if (n === 't') s += c.getText(); else if (n === 'tab') s += ' '; else if (n === 'p' && s && !/\s$/.test(s)) { s += ' '; walk(c); } else walk(c); }); })(el); return s.replace(/\s+/g, ' ').trim(); };
  const tabel = [], paragraf = [];
  (function cari(e) {
    e.getChildren().forEach(c => {
      const n = c.getName();
      if (n === 'tbl') tabel.push(c.getChildren('tr', W).map(tr => tr.getChildren('tc', W).map(tc => teksDari(tc))));
      else if (n === 'p') { const t = teksDari(c); if (t) paragraf.push(t); }
      else cari(c);
    });
  })(XmlService.parse(xml).getRootElement());
  return { tabel: tabel, teks: paragraf.join('\n'), target: /target/i.test(String(namaFile || '')) };
}
function gmKunci_(judul) {
  const n = tmNorm_(judul);
  if (n === 'OLT' || n === 'POP' || n === 'AREA') return 'POP';
  if (/^(NOMORPELANGGAN|NOPELANGGAN|IDPELANGGAN|CUSTOMERID)$/.test(n)) return 'CID';
  if (/^(NAMAPELANGGAN|NAMACUSTOMER|CUSTOMER)$/.test(n)) return 'NAMA';
  if (/^(NOHP|NOMORHP|HP|NOWA|WHATSAPP|TELEPON|TELP)$/.test(n)) return 'NOHP';
  return tmCanon_(judul);
}
function gmMasukSheet_(hasil) {
  const dest = hasil.target ? TM.SH.TARGET : TM.SH.FULL, sh = tmSheet_(dest);
  if (!sh) return { err: 'sheet "' + dest + '" tidak ada' };
  const ada = tmHeaders_(sh).map(tmCanon_);
  const sudah = {}; [TM.SH.FULL, TM.SH.TARGET].forEach(n => tmRead_(n).forEach(r => { const c = tmNorm_(r.CID); if (c) sudah[c] = 1; }));
  const h = { sheet: dest, masuk: 0, dobel: 0, bukanPop: 0, tanpaCid: 0, batas: 0 };
  hasil.tabel.forEach(rows => {
    const hi = rows.findIndex(r => r.filter(c => ['NAMA', 'CID', 'ODP', 'POP', 'SN'].indexOf(gmKunci_(c)) >= 0).length >= 2);
    if (hi < 0) return;
    const kunci = rows[hi].map(gmKunci_), adaPop = kunci.indexOf('POP') >= 0 || kunci.indexOf('ODP') >= 0;
    rows.slice(hi + 1).forEach(r => {
      const o = {}; kunci.forEach((k, i) => { if (k && o[k] === undefined && String(r[i] || '').trim()) o[k] = String(r[i]).trim(); });
      const cid = String(o.CID || '').replace(/\D/g, '');
      if (!cid) { h.tanpaCid++; return; }
      if (gmSisa_() < 1) { h.batas++; return; }
      if (adaPop && !(tmPop_(o.POP) || tmPop_(o.ODP))) { h.bukanPop++; return; }
      if (sudah[cid]) { h.dobel++; return; }
      o.CID = cid; if (tmPop_(o.POP) || tmPop_(o.ODP)) o.POP = tmPop_(o.POP) || tmPop_(o.ODP);
      const baris = {}; Object.keys(o).forEach(k => { if (ada.indexOf(k) >= 0) baris[k] = o[k]; });   // hanya kolom yang sudah ada di sheet
      tmAppendObj_(sh, baris); sudah[cid] = 1; h.masuk++; gmPakai_();
    });
  });
  return h;
}

/* ---------- pintu masuk dari webhook ---------- */
function gmTerima_(m) {
  { // file KMZ / KML daftar ODP (mis. "ION SERDANG BEDAGAI.kmz"): langsung memperbarui sheet ODP
    const fn = String(m.filename || ''), isKm = /\.(kmz|kml)$/i.test(fn) || /^(kmz|kml)$/i.test(m.ext || '');
    if (isKm) {
      if (!m.media) { ccHookLog_(m.grup, '[kmz] ' + fn, 'GAGAL: file tidak ikut terkirim dari Fonnte. Unggah manual di Admin > Sumber Grup.'); return; }
      ccHookLog_(m.grup, '[kmz] ' + fn, gmKmz_(m.media, fn)); return;
    }
  }
  if (gmTugas_(m.grup) === 'PR') { gmPrTerima_(m); return; }
  const nama = String(m.filename || '').toLowerCase(), tugas = gmTugas_(m.grup), bolehT = tugas !== 'CLIENT', bolehC = tugas !== 'TERMINATE';
  if (m.media && bolehT && (/^docx?$/i.test(m.ext || '') || /\.docx$/.test(nama))) {
    const d = gmDocx_(m.media, nama);
    if (d.err) { ccHookLog_(m.grup, '[docx] ' + nama, 'GAGAL: ' + d.err); return; }
    const h = d.tabel.length ? gmKunci(() => gmMasukSheet_(d)) : null;
    if (h && !h.err) { ccHookLog_(m.grup, '[docx] ' + nama, h.sheet + ': ' + h.masuk + ' masuk, ' + h.dobel + ' dobel, ' + h.bukanPop + ' bukan POP, ' + h.tanpaCid + ' tanpa CID' + (h.batas ? ', ' + h.batas + ' DITUNDA (batas ' + GM_MAKS_HARI + '/hari)' : '')); return; }
    const t = gmKunci(() => gmProses_(gmParse_(d.teks), '')); ccHookLog_(m.grup, '[docx teks] ' + nama, (h && h.err ? h.err + '; ' : 'tidak ada tabel; ') + gmRingkas_(t)); return;
  }
  const teks = String(m.pesan || '');
  if (/UPDATE\s+ODP/i.test(teks)) { ccHookLog_(m.grup, teks.slice(0, 80), 'update ODP: ' + gmOdpTeks_(teks)); return; }
  const isiFoto = m.media && /^(jpe?g|png|webp)$/i.test(m.ext || 'jpg') ? m.media : '';
  const ringkas = teks.slice(0, 80);
  const terminate = /LAPORAN HARIAN TERMINATE|BERHENTI BERLANGGANAN|MASIH LANJUT BERLANGGANAN|TIDAK ADA ?DI ?RUMAH|PERANGKAT SUDAH DIAMBIL/i.test(teks);
  let hasil = [];
  if (bolehC && !terminate && typeof WAParser !== 'undefined') hasil.push(gmInstMt_(teks, m.tanggal));          // laporan Instalasi / MT teknisi
  const items = bolehT ? gmParse_(teks) : []; items.forEach(it => { it.tanggal = m.tanggal || tmIso_(new Date()); });   // tanggal = saat laporan dikirim ke grup
  if (items.length) hasil.push('terminate: ' + gmRingkas_(gmKunci(() => gmProses_(items, items.length === 1 ? isiFoto : ''))));
  hasil = hasil.filter(Boolean);
  if (hasil.length) ccHookLog_(m.grup, ringkas, 'laporan grup -> ' + hasil.join(' | '));
}
// baca file .kmz / .kml (daftar ODP) dari URL lalu perbarui sheet ODP
function gmKmz_(url, nama) {
  try {
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) return 'GAGAL unduh (HTTP ' + res.getResponseCode() + ')';
    let blob = res.getBlob(), xml = '';
    if (/\.kmz$/i.test(nama) || String(blob.getContentType()).indexOf('zip') >= 0 || blob.getBytes()[0] === 0x50) {
      const f = Utilities.unzip(blob.setContentType('application/zip')).filter(b => /\.kml$/i.test(b.getName()))[0];
      if (!f) return 'GAGAL: tidak ada .kml di dalam KMZ';
      xml = f.getDataAsString('UTF-8');
    } else xml = blob.getDataAsString('UTF-8');
    const rows = [];
    const jalan = (el, jalur) => {
      const kids = el.getChildren(); let nm = '';
      kids.forEach(k => { if (k.getName() === 'name') nm = k.getText().trim(); });
      if (el.getName() === 'Placemark') {
        let koor = ''; const cari = e => e.getChildren().forEach(c => { if (!koor && c.getName() === 'coordinates') { const p = c.getText().trim().split(/\s+/)[0].split(','); if (p.length >= 2) koor = p[1] + ',' + p[0]; } else cari(c); });
        cari(el); if (nm) rows.push({ odp: nm, olt: jalur.join(' / '), pop: jalur.join(' / '), koordinat: koor }); return;
      }
      const j = nm && el.getName() !== 'kml' ? jalur.concat(nm) : jalur;
      kids.forEach(k => { if (k.getName() !== 'name') jalan(k, j); });
    };
    jalan(XmlService.parse(xml).getRootElement(), []);
    if (!rows.length) return 'tidak ada titik ODP di file';
    const h = gmKunci(() => tmOdpSimpan_(rows, nama.slice(0, 60)));
    return rows.length + ' titik ODP dibaca: ' + h.tambah + ' baru, ' + h.ubah + ' diperbarui';
  } catch (e) { return 'GAGAL: ' + e.message; }
}
// "UPDATE ODP BARU ... OLT PERBAUNGAN1 / ODP-PRBGN-20985-206 ( Jl.Perbatasan 01B )" -> sheet ODP (supaya POP bisa dikenali lewat nama ODP)
function gmOdpTeks_(teks) {
  const olt = (/OLT\s+([A-Za-z ]+?)\s*\d*\s*$/im.exec(teks) || [])[1] || '', rows = [];
  const re = /(ODP[\s\-]+[A-Za-z]+[\s\-]+\d+[\s\-]+\d+)\s*(?:\(\s*([^)]*?)\s*\))?/gi; let m;
  while ((m = re.exec(teks))) rows.push({ kode: m[1].replace(/\s+/g, ''), odp: m[2] || '', olt: olt });
  if (!rows.length) return 'tidak ada ODP terbaca';
  // hanya ODP-PRBGN (Perbaungan) dan ODP-PTCRMN (Pantai Cermin); kode lain (mis. RPRPT, LBPKB = Serdang Bedagai) bukan wilayah kita
  const ok = rows.filter(r => /^ODP-?(PRBGN|PTCRMN)-/i.test(r.kode)), lewat = rows.length - ok.length;
  if (!ok.length) return 'semua ' + rows.length + ' ODP bukan PRBGN/PTCRMN, dilewati';
  const h = gmKunci(() => tmOdpSimpan_(ok.map(r => ({ odp: r.odp || r.kode, kode: r.kode, olt: r.olt, pop: /PTCRMN/i.test(r.kode) ? 'PANTAI CERMIN' : 'PERBAUNGAN' })), 'UPDATE ODP GRUP'));
  return h.tambah + ' ODP baru, ' + h.ubah + ' diperbarui' + (lewat ? ', ' + lewat + ' bukan PRBGN/PTCRMN dilewati' : '');
}
// Instalasi / MT: dibaca pembaca laporan teknisi (WaParser.gs) lalu diimpor dengan aturan anti-dobel yang sama dengan halaman Impor
function gmInstMt_(teks, tgl) {
  // laporan yang sama biasanya dikirim ke 2-3 grup sekaligus: yang sudah berhasil diproses dalam 6 jam dilewati (mengurangi antrean kunci)
  const ck = 'im_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(teks) + '|' + (tgl || ''))).slice(0, 20), cache = CacheService.getScriptCache();
  if (cache.get(ck)) return 'laporan sama sudah diproses';
  let ex; try { ex = WAParser.ekstrak(teks, { mode: 'campur', ragu: 'lewati', mtHanyaGanti: false }); } catch (e) { return 'pembaca gagal: ' + e.message; }
  const hariIni = tgl || tmIso_(new Date());
  const rows = ex.baris.filter(r => r.sheet === 'Instalasi' || r.sheet === 'MT').map(r => Object.assign({}, r, { tanggal: hariIni }));
  // blok "(dismental)" di laporan teknisi = perangkat sudah dicabut: itu Terminate, diproses seperti laporan Terminate biasa (dulu terbuang diam-diam)
  const term = ex.baris.filter(r => r.sheet === 'TERMINATE').map(r => ({ jenis: 'TERMINATE', nama: r.nama, cid: r.cid, odp: r.odp, pop: r.pop || r.popasli, sn: r.sn, psn: r.psn, ket: r.ket, tanggal: hariIni }));
  if (!rows.length && !term.length) return '';
  const out = []; let ok = false;
  if (rows.length) {
    const r = tmImporWA_({ rows: rows }, { user: 'GRUP WA' });
    ok = ok || r.status === 'success';
    out.push(r.status === 'success' ? 'Instalasi/MT: ' + r.message : 'Instalasi/MT gagal: ' + r.message);
  }
  if (term.length) { out.push('terminate (dismental): ' + gmRingkas_(gmKunci(() => gmProses_(term, '')))); ok = true; }
  if (ok) { try { cache.put(ck, '1', 21600); } catch (e) { /* abaikan */ } }
  return out.join(' | ');
}
function gmKunci(fn) { const lock = LockService.getScriptLock(); lock.waitLock(90000); try { return fn(); } finally { lock.releaseLock(); } }
// uji manual dari halaman Impor: tempel teks laporan
function gmUjiTeks_(d) {
  const items = gmParse_(String(d.teks || ''));
  if (!items.length) return tmErr_('Tidak ada data yang terbaca. Pastikan format "Nama : … CID : …".');
  const lock = LockService.getScriptLock(); lock.waitLock(90000);
  try { const h = gmProses_(items, ''); return { status: 'success', message: items.length + ' data terbaca: ' + gmRingkas_(h) + '.' }; } finally { lock.releaseLock(); }
}

/* ---------- simpan pesan grup mentah + "Ambil ulang yang terlewat" ---------- */
const GM_SH_MENTAH = 'GRUP MENTAH', GM_KOLOM = ['WAKTU', 'GRUP', 'PESAN', 'MEDIA', 'EXT', 'FILENAME'];
// dipanggil webhook untuk tiap pesan grup sumber; log webhook hanya menyimpan 200 huruf, jadi teks utuh disimpan di sini
function gmSimpan_(m) {
  const teks = String(m.pesan || '');
  if (teks.length < 40 && !m.filename) return;
  const sh = tmSheetEnsure_(GM_SH_MENTAH, GM_KOLOM);
  tmAppendObj_(sh, { WAKTU: new Date(), GRUP: m.grup, PESAN: teks.slice(0, 45000), MEDIA: m.media || '', EXT: m.ext || '', FILENAME: m.filename || '' });
  if (sh.getLastRow() > 400) sh.deleteRows(2, 150);
}
// proses ulang pesan grup yang tersimpan (hari terakhir); aman diulang karena data yang sudah ada dilewati sebagai dobel
function gmAmbilUlang_(d) {
  const hari = Math.min(14, Math.max(1, Number(d.hari) || 3)), batas = Date.now() - hari * 86400000, mulai = Date.now();
  const sh = tmSheetEnsure_(GM_SH_MENTAH, GM_KOLOM), rows = tmRead_(GM_SH_MENTAH).filter(r => r.WAKTU instanceof Date && r.WAKTU.getTime() >= batas);
  const hitung = () => [TM.SH.LOG, TM.SH.INSTALASI, TM.SH.MT].map(n => { const x = tmSheet_(n); return x ? x.getLastRow() : 0; });
  const awal = hitung(); let n = 0, lewat = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (Date.now() - mulai > 240000) { lewat = rows.length - i; break; }              // batas waktu Apps Script
    if (!gmSumber_(r.GRUP)) { continue; }
    try { gmTerima_({ grup: r.GRUP, pesan: r.PESAN, media: r.MEDIA, ext: r.EXT, filename: r.FILENAME, tanggal: tmIso_(r.WAKTU) }); n++; } catch (e) { Logger.log('ambil ulang: ' + e.message); }
  }
  const akhir = hitung();
  return { status: 'success', message: n + ' pesan grup (' + hari + ' hari terakhir) diperiksa ulang. Baris baru: Terminate/Kunjungan/Lanjut +' + (akhir[0] - awal[0]) + ', Instalasi +' + (akhir[1] - awal[1]) + ', MT +' + (akhir[2] - awal[2]) + '.' + (lewat ? ' ' + lewat + ' pesan belum sempat, tekan lagi.' : '') + (rows.length ? '' : ' Belum ada pesan grup tersimpan (mulai tersimpan setelah versi ini dipasang).') };
}

/* ---------- daftar grup dari Fonnte ---------- */
function ccTujuanFonnte_() {
  const e = ccApiPilih_('LAPORAN', 'WA') || ccApiPilih_('CHAT_CLIENT', 'WA');
  if (!e) return tmErr_('Belum ada API WhatsApp. Atur di Profil > Pengaturan API.');
  let j = {};
  try {
    UrlFetchApp.fetch('https://api.fonnte.com/fetch-group', { method: 'post', headers: { Authorization: e.token }, muteHttpExceptions: true });
    j = JSON.parse(UrlFetchApp.fetch('https://api.fonnte.com/get-whatsapp-group', { method: 'post', headers: { Authorization: e.token }, muteHttpExceptions: true }).getContentText());
  } catch (x) { return tmErr_('Gagal menghubungi Fonnte: ' + x.message); }
  if (j.status === false) return tmErr_('Fonnte menolak: ' + (j.reason || 'tidak diketahui'));
  const arr = Array.isArray(j.data) ? j.data : [];
  const a = ccTujuanList_();
  let baru = 0;
  arr.forEach(g => {
    const id = String(g.id || g.ID || g.Id || '').trim(), nama = String(g.name || g.Name || g.subject || id).trim().slice(0, 40);
    if (!/@g\.us$/i.test(id)) return;
    const ada = a.filter(x => String(x.nomor).toLowerCase() === id.toLowerCase())[0];
    if (ada) { ada.nama = nama; } else { a.push({ nama: nama, nomor: id }); baru++; }
  });
  PropertiesService.getScriptProperties().setProperty('TUJUAN_LIST', JSON.stringify(a.slice(0, 100)));
  return { status: 'success', data: a, message: arr.length + ' grup dari Fonnte, ' + baru + ' baru ditambahkan.' };
}


/* ---------- grup "PR TERMINATE YANG BELUM DIAMBIL" (tim instalasi: pin lokasi + foto + nama lama) ---------- */
// Tiap pengirim dilacak sendiri (kolom MEMBER) supaya data orang yang berbeda tidak tertukar. Lokasi -> ODP terdekat dari titik KMZ (sheet ODP),
// dicocokkan dengan data client di Instalasi/MT, lalu masuk Baris 1. Pertanyaan konfirmasi ODP dikirim lewat API WhatsApp khusus (fungsi "Grup PR").
const GM_SH_PR = 'PR GRUP', GM_PR_KOLOM = ['ID', 'WAKTU', 'GRUP', 'PENGIRIM', 'MEMBER', 'NAMA', 'CID', 'KOORDINAT', 'LINKMAPS', 'FOTO', 'KET', 'ODPTERDEKAT', 'JARAKM', 'ODPDATA', 'STATUS', 'KUNCI', 'REAKSI', 'CATATAN'];
const GM_PR_MENIT = 60;
// koordinat sebuah baris PR GRUP (kolom KOORDINAT "lat,lng"; baris lama masih memakai kolom LAT & LNG)
function gmPrLok_(r) {
  const m = /(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/.exec(String(r.KOORDINAT || ''));
  if (m) return { lat: +m[1], lng: +m[2] };
  const a = parseFloat(String(r.LAT == null ? '' : r.LAT).replace(',', '.')), b = parseFloat(String(r.LNG == null ? '' : r.LNG).replace(',', '.'));
  return isNaN(a) || isNaN(b) ? null : { lat: a, lng: b };
}
function gmKoordinat_(t) {
  t = String(t || '');
  const m = /(-?\d{1,3}\.\d{3,})\s*[, ]\s*(-?\d{1,3}\.\d{3,})/.exec(t); if (m) return { lat: +m[1], lng: +m[2] };
  const kk = /(-?\d{1,3}),(\d{4,})\s*[,;]\s*(-?\d{1,3}),(\d{4,})/.exec(t);       // koma desimal: 3,6078672, 98,9880513 (dipakai bila tidak ada pin lokasi)
  if (kk) return { lat: +(kk[1] + '.' + kk[2]), lng: +(kk[3] + '.' + kk[4]) };
  // format derajat: 3°29'47.28"N 98°40'53.15"E
  const d = /(\d{1,2})\s*°\s*(\d{1,2})\s*['\u2032]\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|\u2033|'')?\s*([NS])[\s,]*(\d{1,3})\s*°\s*(\d{1,2})\s*['\u2032]\s*(\d{1,2}(?:\.\d+)?)\s*(?:"|\u2033|'')?\s*([EW])/i.exec(t);
  if (!d) return null;
  const lat = (+d[1] + d[2] / 60 + d[3] / 3600) * (/s/i.test(d[4]) ? -1 : 1), lng = (+d[5] + d[6] / 60 + d[7] / 3600) * (/w/i.test(d[8]) ? -1 : 1);
  return { lat: lat, lng: lng };
}
// lokasi dari tautan Google Maps yang ditempel di chat (tautan pendek diikuti dulu; gratis, tanpa Fonnte lokasi)
function gmKoordinatTautan_(t) {
  let u = (/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)\S*/i.exec(String(t || '')) || [])[0];
  for (let i = 0; u && i < 4; i++) {
    u = decodeURIComponent(u.replace(/[)\].,]+$/, '')).replace(/%2C/gi, ',');
    const d = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(u), k = d ? { lat: +d[1], lng: +d[2] } : gmKoordinat_(u);
    if (k) return k;
    try { const r = UrlFetchApp.fetch(u, { followRedirects: false, muteHttpExceptions: true }); const l = r.getHeaders().Location || r.getHeaders().location; if (!l) return null; u = l; } catch (e) { return null; }
  }
  return null;
}
function gmJarak_(a, b, c, d) { const R = 6371000, r = x => x * Math.PI / 180, x = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); }
// titik POP/OLT di sheet ODP (placemark bernama "POP/OLT <NAMA>" dari KMZ): POP sebuah lokasi = titik POP terdekat
let GM_TPOP = null;                                    // daftar titik POP, dibaca sekali per eksekusi
function gmPopTerdekat_(lat, lng) {
  if (!GM_TPOP) {
    GM_TPOP = [];
    try {
      tmRead_('ODP').forEach(r => {
        const m = /^\(?\s*POP\s*\/\s*OLT\s+(.+?)\s*\)?$/i.exec(String(r.ODP || r.KODE || '').trim()); if (!m) return;
        const k = String(r.KOORDINAT || '').split(','), la = parseFloat(k[0]), lo = parseFloat(k[1]); if (isNaN(la) || isNaN(lo)) return;
        GM_TPOP.push({ pop: tmPopKode_(m[1]) || m[1].trim().toUpperCase(), la: la, lo: lo });
      });
    } catch (e) { GM_TPOP = []; }
  }
  let best = null;
  GM_TPOP.forEach(t => { const j = gmJarak_(lat, lng, t.la, t.lo); if (!best || j < best.j) best = { pop: t.pop, j: j }; });
  return best;
}
function gmOdpTerdekat_(lat, lng) {
  let best = null;
  tmRead_('ODP').forEach(r => {
    const k = String(r.KOORDINAT || '').split(','); if (k.length < 2) return;
    const la = parseFloat(k[0]), lo = parseFloat(k[1]); if (isNaN(la) || isNaN(lo)) return;
    const j = gmJarak_(lat, lng, la, lo); if (!best || j < best.j) best = { odp: String(r.ODP || r.KODE || '').replace(/^\(\s*/, '').replace(/\s*\)$/, '').trim(), pop: String(r.POP || ''), j: j };
  });
  return best;
}
// cari data client (CID dulu, lalu nama persis, lalu nama yang mengandung bila hanya satu)
function gmCariKlien_(nama, cid) {
  const c = tmCidDigit_(cid), n = tmNorm_(nama); let kandidat = [];
  [TM.SH.INSTALASI, TM.SH.MT, TM.SH.FULL, TM.SH.TARGET].forEach(sn => {
    let rows = []; try { rows = tmRead_(sn); } catch (e) { rows = []; }
    rows.forEach(r => { if (c && tmCidDigit_(r.CID) === c) kandidat.unshift(r); else if (!c && n && tmNorm_(r.NAMA) === n) kandidat.push(r); });
  });
  if (!kandidat.length && !c && n.length >= 5) {
    const mir = []; [TM.SH.INSTALASI, TM.SH.MT].forEach(sn => { let rows = []; try { rows = tmRead_(sn); } catch (e) { rows = []; } rows.forEach(r => { if (tmNorm_(r.NAMA).indexOf(n) >= 0) mir.push(r); }); });
    const unik = {}; mir.forEach(r => { unik[tmCidDigit_(r.CID)] = r; }); if (Object.keys(unik).length === 1) kandidat = [mir[0]];
  }
  const r = kandidat[0]; if (!r) return null;
  const lengkap = kandidat.filter(x => String(x.SN || '').trim())[0] || r;
  return { nama: String(r.NAMA || '').trim(), cid: tmCidDigit_(r.CID), sn: String(lengkap.SN || '').trim(), psn: String(lengkap.PSN || '').trim(), odp: tmOdpAkhir_(String(r.ODP || '')), pop: tmPopKode_(r.POP) };
}
// chat pribadi dari nomor anggota tim yang didaftarkan di Sumber Grup dengan tugas PR diperlakukan sama seperti grup PR
function gmPrPribadi_(hp) { return !!hp && gmSumber_(hp) && gmTugas_(hp) === 'PR'; }
function gmPrKonfirmasi_(tanya, teks, siapa) {
  const ya = /^(ya|iya|y|ok|oke|benar|betul|sesuai)\b/i.test(teks), odpFinal = ya ? tanya.ODPTERDEKAT : tmOdpAkhir_(teks);
  tmUpdateRows_(GM_SH_PR, r => r.ID === tanya.ID, { STATUS: 'KONFIRMASI', ODPDATA: odpFinal });
  tmUpdateRows_(TM.SH.B1, r => tmNorm_(r.NAMA) === tmNorm_(tanya.NAMA) && tmNorm_(r.NAMATS) === tmNorm_(tanya.PENGIRIM), { ODP: odpFinal, KET: 'ODP dikonfirmasi ' + siapa + ': ' + odpFinal });
  return 'ODP dikonfirmasi ' + siapa + ' -> ' + odpFinal;
}
// pertanyaan konfirmasi ODP. Mode (Admin > Sumber Grup): PENGIRIM = chat pribadi pengirim (bawaan), GRUP, ADMIN = chat pribadi admin,
// PENGIRIM_ADMIN, KEDUANYA = grup + admin, MATI = bot tidak bertanya (data tetap dicatat)
function gmPrKirim_(tujuan, teks, member) {
  const mode = ccProp_('PR_TANYA') || 'PENGIRIM';
  if (mode === 'MATI') return 'bot pertanyaan dinonaktifkan admin, tidak bertanya';
  const e = ccApiPilih_('PR_GRUP', 'WA');
  if (!e) return 'API khusus "Grup PR" belum diatur (Profil > Pengaturan API, centang fungsi "Grup PR"), pertanyaan tidak terkirim';
  const hp = ccNoHp_(ccProp_('PR_ADMIN_HP')), pribadi = ccNoHp_(member) || '', target = [];
  if (mode === 'PENGIRIM' || mode === 'PENGIRIM_ADMIN') target.push(pribadi || tujuan);
  if (mode === 'GRUP' || mode === 'KEDUANYA') target.push(tujuan);
  if ((mode === 'ADMIN' || mode === 'PENGIRIM_ADMIN' || mode === 'KEDUANYA') && hp) target.push(hp);
  if (!target.length) target.push(tujuan);
  return target.filter((t, k, a) => a.indexOf(t) === k).map(t => { const r = ccWaKirimE_(e, t, teks); return (t === hp ? 'ke admin: ' : /@g\.us$/.test(t) ? 'ke grup: ' : 'ke pribadi pengirim: ') + (r.ok ? 'terkirim' : 'gagal ' + r.msg); }).join('; ');
}
// balasan lewat chat pribadi: dari admin (pertanyaan terbaru) atau dari pengirim data itu sendiri (pertanyaannya sendiri)
function gmPrAdmin_(hp, teks) {
  const adm = ccNoHp_(ccProp_('PR_ADMIN_HP')); teks = String(teks || '').trim();
  if (!hp || !teks || teks.length > 80 || /^🤖/.test(teks) || ccProp_('PR_TANYA') === 'MATI') return false;
  const batas = Date.now() - 24 * 3600000, rows = tmRead_(GM_SH_PR).filter(x => x.STATUS === 'TANYA' && x.WAKTU instanceof Date && x.WAKTU.getTime() >= batas);
  const r = (hp === adm ? rows : rows.filter(x => ccNoHp_(x.MEMBER) === hp)).pop();
  if (!r) return false;
  const h = gmKunci(() => gmPrKonfirmasi_(r, teks, hp === adm ? 'admin' : r.PENGIRIM));
  ccHookLog_(hp, teks, 'grup PR -> ' + h); return true;
}
// pengaturan tujuan pertanyaan (halaman Sumber Grup)
function gmPrAtur_(d) {
  const p = PropertiesService.getScriptProperties();
  if (d.mode !== undefined) {
    const mode = ['PENGIRIM', 'GRUP', 'ADMIN', 'PENGIRIM_ADMIN', 'KEDUANYA', 'MATI'].indexOf(d.mode) >= 0 ? d.mode : 'PENGIRIM', hp = d.hp ? ccNoHp_(d.hp) : '';
    if (d.hp && !hp) return tmErr_('Nomor HP admin tidak valid (pakai 08xx / 628xx).');
    if (['ADMIN', 'PENGIRIM_ADMIN', 'KEDUANYA'].indexOf(mode) >= 0 && !hp) return tmErr_('Isi nomor HP Anda untuk pertanyaan lewat chat pribadi admin.');
    p.setProperty('PR_TANYA', mode); p.setProperty('PR_ADMIN_HP', hp);
  }
  return { status: 'success', mode: ccProp_('PR_TANYA') || 'PENGIRIM', hp: ccProp_('PR_ADMIN_HP'), message: 'Pengaturan pertanyaan Grup PR disimpan.' };
}
// satu orang bisa tercatat sebagai nomor HP atau ID samaran WhatsApp (@lid): samakan ke nomor HP bila pemetaannya sudah dikenal, supaya foto & pin orang yang sama tergabung jadi satu data
function gmMemberKanon_(v) {
  const t = String(v == null ? '' : v).split('@')[0], d = ccLidDigit_(t);
  if (!d || d.length !== t.replace(/\D/g, '').length || t.replace(/\D/g, '') !== t) return t || '?';       // bukan angka murni (nama): apa adanya
  return ccLidCari_(d) || d;
}
// kunci pesan memuat ID samaran pengirim, member memuat nomor HP-nya: simpan pasangannya
function gmPelajariLid_(m) {
  try {
    const kj = m.kunci ? JSON.parse(m.kunci) : null, lid = kj && /@lid$/.test(String(kj.participant || '')) ? kj.participant : '', hp = String(m.member || '').split('@')[0];
    if (lid && /^\d{8,15}$/.test(hp) && ccLidDigit_(lid) !== hp) ccLidSimpan_(lid, hp);
  } catch (e) { /* kunci tidak terbaca */ }
}
function gmPrTerima_(m) {
  const teks = String(m.pesan || '').replace(/[\u200e\u200f]/g, '').trim();
  if (/^🤖/.test(teks)) { ccHookLog_(m.grup, teks.slice(0, 80), 'grup PR: gema pesan bot, diabaikan'); return; }
  gmPelajariLid_(m);
  const member = gmMemberKanon_(String(m.member || m.nama || '?')), pengirim = String(m.nama || m.member || '?');
  const lok = gmKoordinat_(m.lokasi) || gmKoordinat_(teks) || gmKoordinatTautan_(teks);
  const foto = m.media && /^(jpe?g|png|webp)$/i.test(m.ext || 'jpg') ? m.media : '';
  const nm = /nama\s*(?:lama|pelanggan|klien|cust\w*)\s*[:\-]?\s*(.+)/i.exec(teks) || /^[\s\W]*(?:a\/n|an|nama)\s*[:\-]\s*(.+)/im.exec(teks);
  const cidM = /\b(\d{12})\b/.exec(teks);
  if (!lok && !foto && !nm && !cidM && (teks.length < 2 || /^non-text message$/i.test(teks))) { ccHookLog_(m.grup, teks, 'grup PR: tanpa isi yang bisa dibaca (lokasi=' + (m.lokasi || 'kosong') + ', url=' + (m.media ? 'ada' : 'kosong') + ', tipe=' + (m.ext || '-') + ') - Fonnte tidak mengirim isi pin/foto?'); return; }
  // foto yang sama datang dua kali (WhatsApp HD mengirim salinan kedua dengan ID pesan lain): bukan data baru, cukup catat kuncinya supaya reaksi di salinan mana pun terbaca
  const kFoto = foto ? 'prf_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, m.grup + '|' + member + '|' + teks)).slice(0, 30) : '';
  const idDup = kFoto ? CacheService.getScriptCache().get(kFoto) : '';
  if (idDup) {
    try {
      const kk = JSON.parse(m.kunci || 'null');
      if (kk && kk.id) gmKunci(() => {
        const r0 = tmRead_(GM_SH_PR).filter(x => String(x.ID) === idDup).pop(); if (!r0) return;
        const lama = (() => { try { return JSON.parse(r0.KUNCI || '[]'); } catch (e) { return []; } })();
        if (!lama.some(x => x.id === kk.id)) { lama.push({ remoteJid: kk.remoteJid, id: kk.id, participant: kk.participant, fromMe: !!kk.fromMe }); tmUpdateRows_(GM_SH_PR, x => String(x.ID) === idDup, { KUNCI: JSON.stringify(lama.slice(-8)) }); }
      });
    } catch (e) { /* kunci tidak terbaca */ }
    ccHookLog_(m.grup, teks.slice(0, 80), 'grup PR -> foto kembar (salinan kedua), digabung ke data yang sama'); return;
  }
  GM_FOTO_GALAT = '';
  const fotoDrive = foto ? gmFoto_(foto) : '';
  if (foto && !fotoDrive) ccHookLog_(m.grup, '[foto]', 'grup PR: foto GAGAL disimpan - ' + (GM_FOTO_GALAT || 'sebab tidak diketahui'));
  let hasil = '';
  gmKunci(() => {
    tmSheetEnsure_(GM_SH_PR, GM_PR_KOLOM);
    const batas = Date.now() - GM_PR_MENIT * 60000;
    const milik = tmRead_(GM_SH_PR).filter(r => r.GRUP === m.grup && gmMemberKanon_(r.MEMBER) === member && r.WAKTU instanceof Date && r.WAKTU.getTime() >= batas);
    const tanya = milik.filter(r => r.STATUS === 'TANYA').pop(), baru = milik.filter(r => r.STATUS === 'BARU').pop();
    const jawab = tanya && (tanya.NAMA || tanya.CID) && !lok && !foto && !nm && !cidM && teks.length > 0 && teks.length <= 80 && (/^(ya|iya|y|ok|oke|benar|betul|sesuai)\b/i.test(teks) || /\d/.test(teks));   // data tanpa nama belum ditanya ODP: teks pendek = nama
    if (jawab) {                                                    // balasan atas pertanyaan konfirmasi ODP dari orang yang sama
      hasil = gmPrKonfirmasi_(tanya, teks, pengirim); return;
    }
    const tanpaNama = milik.filter(r => r.STATUS === 'TANYA' && !r.CID && !String(r.NAMA || '').trim() && r.WAKTU.getTime() >= Date.now() - 10 * 60000).pop();                 // sudah masuk Baris 1 tanpa nama: nama/CID susulan melengkapi
    const baris1 = teks.split(/\n+/)[0].trim();
    const mirip = /^[A-Za-z.' ]{2,40}$/.test(baris1) && baris1.split(/\s+/).length <= 4 && !/\b(ya|yg|yang|nya|siapa|apa|kok|mau|sudah|udah|saudah|sdh|oke|ok|siap|thanks|makasih|terima|kasih|iya|gak|ga|tidak|bisa|dong|loy|bang|kak|min|admin|pak|bu|tolong|mohon|info|core|ion)\b/i.test(baris1);   // mirip nama orang, bukan obrolan
    const teksPolos = !lok && !foto && !nm && !cidM && teks && !/^non-text/i.test(teks) && baris1.length <= 60;
    const ketPolos = teksPolos && /(rumah|warna|depan|samping|belakang|sebelah|dekat|gang|jalan|\bjl\b|\bgg\b|pagar|toko|warung|\bcat\b)/i.test(teks);     // ciri rumah = keterangan, bukan nama
    const serumpun = lok ? tmRead_(GM_SH_PR).filter(r => r.GRUP === m.grup && r.WAKTU instanceof Date && r.WAKTU.getTime() >= Date.now() - 10 * 60000 && (r.STATUS === 'BARU' || r.STATUS === 'TANYA') && (() => {
      const l = gmPrLok_(r); if (l) return gmJarak_(l.lat, l.lng, lok.lat, lok.lng) <= 150;                  // pin "bagikan lokasi" untuk rumah yang sama (tikor di teks) = satu data
      return gmMemberKanon_(r.MEMBER) === member || r.WAKTU.getTime() >= Date.now() - 3 * 60000;     // teks+foto lalu pin dari orang lain (diteruskan) dalam 3 menit
    })()).pop() : null;
    let row = serumpun ? serumpun : (lok && baru && gmPrLok_(baru)) ? null                                         // pin kedua sebelum data pertama selesai: data baru, bukan menimpa
      : baru || (tanpaNama && !lok && (nm || cidM || (teksPolos && mirip && !ketPolos)) ? tanpaNama : (milik.length && !lok && !nm && !cidM ? milik[milik.length - 1] : null));       // foto susulan: ke data terakhir orang yang sama
    if (!lok && !foto && milik.length && (nm || cidM || (teksPolos && mirip && !ketPolos))) {   // nama/CID menyusul = milik data TERAKHIR yang belum bernama, bukan data lama
      const t = milik[milik.length - 1]; row = (!t.NAMA && !t.CID) ? t : null;
    }
    if (foto && row && row.FOTO && !lok && !nm && !cidM) row = null;      // data sebelumnya sudah punya foto: foto baru = awal data berikutnya (urutan kiriman: foto, pin, nama)
    const polos = !lok && !foto && !nm && !cidM && teks && !/^non-text/i.test(teks);              // obrolan biasa tanpa pin/foto/nama/CID
    if (polos && !ketPolos && !(mirip && row && !row.NAMA && !row.CID)) { hasil = 'obrolan biasa, diabaikan'; return; }
    if (ketPolos && !row) { hasil = 'obrolan biasa, diabaikan'; return; }   // jangan buat baris dari obrolan
    if (!row) {
      row = { ID: 'P' + Utilities.getUuid().substring(0, 7).toUpperCase(), WAKTU: new Date(), GRUP: m.grup, PENGIRIM: pengirim, MEMBER: member, NAMA: '', CID: '', KOORDINAT: '', LINKMAPS: '', FOTO: '', KET: '', ODPTERDEKAT: '', JARAKM: '', ODPDATA: '', STATUS: 'BARU' };
      tmAppendObj_(tmSheetEnsure_(GM_SH_PR, GM_PR_KOLOM), row);
    }
    const isi = {};
    const koordLama = String(row.KOORDINAT || '').trim();
    if (lok && (!gmPrLok_(row) || (m.lokasi && koordLama !== lok.lat + ',' + lok.lng))) {      // pin asli (Sherlock) menggantikan tikor dari teks
      isi.KOORDINAT = lok.lat + ',' + lok.lng; isi.LINKMAPS = 'https://maps.google.com/?q=' + lok.lat + ',' + lok.lng;
      try { const t0 = gmOdpTerdekat_(lok.lat, lok.lng); if (t0) { isi.ODPTERDEKAT = t0.odp; isi.JARAKM = Math.round(t0.j); } } catch (e) { /* ODP diisi nanti */ }   // ODP terdekat langsung saat pin masuk
    }
    if (nm && !row.NAMA) isi.NAMA = nm[1].trim().replace(/\s+/g, ' ');
    if (nm && !row.KET) { const sisa = teks.split(/\n+/).map(x => x.replace(/^[\s\W]+/, '').trim()).filter(x => x && !/nama\s*(?:lama|pelanggan|klien)|tikor|koordinat|^\W*kopi\W*$/i.test(x)); if (sisa.length) isi.KET = sisa.join(' | ').slice(0, 300); }   // paket, tgl pasang, nama DS
    if (cidM && !row.CID) isi.CID = cidM[1];
    if (fotoDrive && !row.FOTO) isi.FOTO = fotoDrive;
    if (ketPolos) { isi.KET = ((row.KET ? row.KET + ' | ' : '') + teks.replace(/\s+/g, ' ')).slice(0, 300); }
    else if (polos) {                                                    // teks polos setelah pin = nama klien (baris pertama), sisanya keterangan
      const bar = teks.split(/\n+/).map(x => x.trim()).filter(Boolean);
      if (mirip && bar[0].length <= 60) { isi.NAMA = bar[0]; if (bar.length > 1) isi.KET = bar.slice(1).join(' ').slice(0, 300); }
    }
    if (m.kunci) { try { const kk = JSON.parse(m.kunci), lama = (() => { try { return JSON.parse(row.KUNCI || '[]'); } catch (e) { return []; } })(); if (kk && kk.id && !lama.some(x => x.id === kk.id)) { lama.push({ remoteJid: kk.remoteJid, id: kk.id, participant: kk.participant, fromMe: !!kk.fromMe }); isi.KUNCI = JSON.stringify(lama.slice(-8)); } } catch (e) { /* kunci tidak terbaca */ } }   // untuk reaksi 👍 nanti
    Object.assign(row, isi);
    if (Object.keys(isi).length) tmUpdateRows_(GM_SH_PR, r => r.ID === row.ID, isi);
    if (isi.KOORDINAT && koordLama && row.STATUS !== 'BARU') tmUpdateRows_(TM.SH.B1, r => String(r.KOORDINAT).trim() === koordLama, { KOORDINAT: isi.KOORDINAT, LINKMAPS: isi.LINKMAPS });
    const koordB1 = r => !!row.KOORDINAT && String(r.KOORDINAT).trim() === String(row.KOORDINAT).trim() && tmNorm_(r.NAMATS) === tmNorm_(row.PENGIRIM);
    if (fotoDrive && row.STATUS !== 'BARU') tmUpdateRows_(TM.SH.B1, r => koordB1(r) || (tmNorm_(r.NAMA) === tmNorm_(row.NAMA) && tmNorm_(r.NAMATS) === tmNorm_(row.PENGIRIM)), { FOTORUMAH: fotoDrive });
    if (row.STATUS !== 'BARU' && (isi.NAMA || isi.CID)) {                                       // nama / CID menyusul setelah pin + foto: lengkapi Baris 1 & PR GRUP
      const k2 = gmCariKlien_(row.NAMA, row.CID), nama2 = (k2 && k2.nama) || row.NAMA, cid2 = (k2 && k2.cid) || tmCidDigit_(row.CID);
      tmUpdateRows_(TM.SH.B1, koordB1, { NAMA: nama2, CID: cid2, SN: k2 ? k2.sn : '', PSN: k2 ? k2.psn : '' });
      tmUpdateRows_(GM_SH_PR, r => r.ID === row.ID, { NAMA: nama2, CID: cid2, ODPDATA: k2 ? k2.odp : '' });
      hasil = 'nama/CID menyusul: ' + (nama2 || cid2) + ' dilengkapi di Baris 1';
    }
    if (row.STATUS === 'BARU' && gmPrLok_(row) && (row.NAMA || row.CID || row.FOTO)) {          // pin + (nama / CID / foto): masuk Baris 1 (nama boleh menyusul)                       // lengkap: cari ODP, masuk Baris 1, tanya konfirmasi
      const ll = gmPrLok_(row), lat = ll.lat, lng = ll.lng, t = gmOdpTerdekat_(lat, lng), k = gmCariKlien_(row.NAMA, row.CID);
      const namaF = (k && k.nama) || row.NAMA, cid = (k && k.cid) || tmCidDigit_(row.CID);
      const odp = t ? t.odp : (k ? k.odp : ''), jarak = t ? Math.round(t.j) : '';
      const catatan = 'Dari ' + row.PENGIRIM + (t ? ' | ODP terdekat KMZ: ' + t.odp + ' (' + jarak + ' m)' + (t.j > 300 ? ' JAUH, cek manual' : '') : '') + (k && k.odp ? ' | ODP di data: ' + k.odp + (t && tmNorm_(k.odp) !== tmNorm_(t.odp) ? ' (BEDA)' : ' (cocok)') : '') + (k ? '' : (namaF || cid ? ' | client tidak ditemukan di data' : ' | NAMA BELUM DIKIRIM'));
      let sudah = false; try { sudah = !!cid && tmBacaCid_(TM.SH.B1).list.some(x => x.cid === cid); } catch (e) { sudah = false; }
      if (!sudah) tmAppendObj_(tmSheetEnsure_(TM.SH.B1, ['NAMA', 'CID', 'ODP', 'POP']), { NAMA: namaF, CID: cid, ODP: odp, POP: ((gmPopTerdekat_(lat, lng) || {}).pop) || tmPopKode_(t && t.pop) || (k && k.pop) || gmPopDariOdp_(odp) || '', SN: k ? k.sn : '', PSN: k ? k.psn : '', KOORDINAT: lat + ',' + lng, LINKMAPS: 'https://maps.google.com/?q=' + lat + ',' + lng, KET: catatan, FOTORUMAH: row.FOTO || '', NAMATS: row.PENGIRIM });
      tmUpdateRows_(GM_SH_PR, r => r.ID === row.ID, { STATUS: 'TANYA', ODPTERDEKAT: odp, JARAKM: jarak, ODPDATA: k ? k.odp : '', NAMA: namaF, CID: cid });
      const kirim = !namaF && !cid ? 'pertanyaan ODP ditunda sampai nama dikirim' : gmPrKirim_(m.grup, '🤖 Halo ' + row.PENGIRIM + ' data *' + namaF + '* masuk daftar pengambilan.\nODP terdekat dari lokasi: *' + (odp || 'tidak ketemu') + '*' + (jarak !== '' ? ' (' + jarak + ' m)' : '') + (k && k.odp && t && tmNorm_(k.odp) !== tmNorm_(t.odp) ? '\nODP di data client: ' + k.odp : '') + '\nBenar? Balas *ya*, atau tulis ODP yang benar.', row.MEMBER);
      hasil = 'masuk Baris 1: ' + namaF + ' / ODP ' + (odp || '-') + ' (' + catatan + '); ' + kirim;
    } else hasil = 'dicatat dari ' + pengirim + ' (' + [gmPrLok_(row) ? 'lokasi' : '', row.NAMA || row.CID ? 'nama/CID' : '', row.FOTO ? 'foto' : ''].filter(Boolean).join(', ') + '), menunggu pasangan datanya';
    if (kFoto && row && row.ID) CacheService.getScriptCache().put(kFoto, String(row.ID), teks && !/^non-text/i.test(teks) ? 20 : 8);   // salinan kembar datang dalam hitungan detik
  });
  if (!/^obrolan biasa/.test(hasil)) ccHookLog_(m.grup, teks.slice(0, 80) || (lok ? '[lokasi]' : foto ? '[foto]' : ''), 'grup PR -> ' + hasil);
}

// kirim WhatsApp lewat gateway sendiri (gratis). Isi Properti Skrip: GATEWAY_URL (https://xxx.up.railway.app) dan GATEWAY_KEY (= KIRIM_KEY di Railway)
function gmKirimGateway_(tujuan, pesan, file) {   // file: Blob (foto/dokumen) atau alamat https
  const u = ccProp_('GATEWAY_URL'), k = ccProp_('GATEWAY_KEY');
  if (!u || !k) throw new Error('GATEWAY_URL / GATEWAY_KEY belum diisi');
  const r = UrlFetchApp.fetch((/^https?:\/\//i.test(u) ? u : 'https://' + u).replace(/\/+$/, '') + '/kirim?k=' + encodeURIComponent(k), { method: 'post', contentType: 'application/json', payload: JSON.stringify({ to: tujuan, message: pesan, file: !file ? undefined : typeof file === 'string' ? { url: file } : { base64: Utilities.base64Encode(file.getBytes()), mimetype: file.getContentType(), filename: file.getName() } }), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('gateway ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 100));
  return true;
}

// UJI dari editor Apps Script: pilih fungsi ujiGateway lalu Jalankan. Isi dulu Properti skrip TES_NO (nomor tujuan uji, mis. 0812xxxx). Hasil di "Log eksekusi".
function ujiGateway() {
  const no = ccProp_('TES_NO'); if (!no) throw new Error('Isi dulu properti skrip TES_NO dengan nomor tujuan uji');
  gmKirimGateway_(no, 'Tes gateway ' + new Date().toLocaleTimeString('id-ID'));
  Logger.log('BERHASIL: gateway menerima perintah kirim ke ' + no);
}

// Jalankan SEKALI dari editor (pilih izinDrive > Jalankan) lalu setujui izin Google Drive. Setelah itu buat Versi baru. Hasil di Log eksekusi.
function izinDrive() {
  const f = DriveApp.getFolderById(ccProp_('FOTO_FOLDER_ID') || GM_FOTO_FOLDER);
  const t = f.createFile('tes-izin.txt', 'tes');   // uji tulis: foto PR butuh izin menulis
  t.setTrashed(true);
  Logger.log('BERHASIL: bisa membuka dan MENULIS ke folder foto "' + f.getName() + '"');
}

/* ---------- reaksi 👍 di grup PR bila data sudah diverif / pindah ke Baris 2 ---------- */
function gmReaksiGateway_(key, emoji) {
  const u = ccProp_('GATEWAY_URL'), k = ccProp_('GATEWAY_KEY');
  if (!u || !k) throw new Error('GATEWAY_URL / GATEWAY_KEY belum diisi');
  const r = UrlFetchApp.fetch((/^https?:\/\//i.test(u) ? u : 'https://' + u).replace(/\/+$/, '') + '/reaksi?k=' + encodeURIComponent(k), { method: 'post', contentType: 'application/json', payload: JSON.stringify({ key: key, emoji: emoji || '👍' }), muteHttpExceptions: true });
  if (r.getResponseCode() !== 200) throw new Error('gateway ' + r.getResponseCode() + ' ' + r.getContentText().slice(0, 100));
}
// semua baris PR GRUP milik data ini (CID sama atau nama sama) yang belum diberi reaksi
function gmPrReaksi_(cid, nama) {
  const c = tmCidDigit_(cid), n = tmNorm_(nama); let ok = 0;
  try {
    tmRead_(GM_SH_PR).forEach(r => {
      if (String(r.REAKSI) === 'YA' || !r.KUNCI) return;
      const cocok = (c && tmCidDigit_(r.CID) === c) || (n && tmNorm_(r.NAMA) === n); if (!cocok) return;
      let ks = []; try { ks = JSON.parse(r.KUNCI); } catch (e) { return; }
      let sukses = 0; ks.forEach(k => { try { gmReaksiGateway_(k, '👍'); sukses++; } catch (e) { Logger.log('reaksi gagal: ' + e.message); } });
      if (sukses) { tmUpdateRows_(GM_SH_PR, x => x.ID === r.ID, { REAKSI: 'YA' }); ok++; }
    });
  } catch (e) { Logger.log('gmPrReaksi_: ' + e.message); }
  return ok;
}
// tombol "Perbarui": periksa semua baris PR GRUP (kurang lengkap / ODP beda / jauh), isi kolom CATATAN, dan beri 👍 untuk yang sudah diverif / ada di Baris 2
function gmPrPerbarui_() {
  tmSheetEnsure_(GM_SH_PR, GM_PR_KOLOM); tmEnsureCols_(tmSheet_(GM_SH_PR), GM_PR_KOLOM);
  const b2 = tmRead_(TM.SH.B2), b1 = tmRead_(TM.SH.B1), selesai = r => {
    const c = tmCidDigit_(r.CID), n = tmNorm_(r.NAMA);
    return b2.some(x => (c && tmCidDigit_(x.CID) === c) || (n && tmNorm_(x.NAMA) === n)) ||
           b1.some(x => ((c && tmCidDigit_(x.CID) === c) || (n && tmNorm_(x.NAMA) === n)) && Object.keys(x).some(k => /^VERIF\d*AMBIL$/.test(k) && String(x[k]).trim()));
  };
  const rows = tmRead_(GM_SH_PR), perGrup = {}; let lengkap = 0, reaksi = 0;
  rows.forEach(r => {
    if (!(r.NAMA || r.CID || r.KOORDINAT || r.FOTO || r.LAT)) return;
    const kurang = []; if (!r.NAMA && !r.CID) kurang.push('nama'); if (!gmPrLok_(r)) kurang.push('lokasi'); if (!r.FOTO) kurang.push('foto');
    const cek = []; if (r.ODPDATA && r.ODPTERDEKAT && tmNorm_(r.ODPDATA) !== tmNorm_(r.ODPTERDEKAT)) cek.push('ODP beda (' + r.ODPTERDEKAT + ' / ' + r.ODPDATA + ')'); if (Number(r.JARAKM) > 300) cek.push('ODP jauh ' + r.JARAKM + ' m');
    const catatan = (kurang.length ? 'KURANG: ' + kurang.join(', ') : 'LENGKAP') + (cek.length ? ' | CEK: ' + cek.join(', ') : '');
    if (String(r.CATATAN) !== catatan) tmUpdateRows_(GM_SH_PR, x => x.ID === r.ID, { CATATAN: catatan });
    if (!kurang.length && !cek.length) lengkap++;
    else (perGrup[r.GRUP || '(pribadi)'] = perGrup[r.GRUP || '(pribadi)'] || []).push({ id: r.ID, pengirim: r.PENGIRIM, nama: r.NAMA, catatan: catatan });
    if (String(r.REAKSI) !== 'YA' && r.KUNCI && selesai(r)) reaksi += gmPrReaksi_(r.CID, r.NAMA);
  });
  return { status: 'success', total: rows.length, lengkap: lengkap, reaksi: reaksi, perGrup: perGrup,
    message: rows.length + ' baris diperiksa, ' + lengkap + ' lengkap & sesuai, ' + reaksi + ' diberi 👍 (sudah diverif).' };
}

// reaksi (emoji) yang dipasang orang langsung di WhatsApp pada pesan data = data itu sudah diambil
function gmPrReaksiMasuk_(idPesan, emoji, grup) {
  if (!idPesan || !emoji) return 'reaksi dicabut / kosong, diabaikan';
  if (!/^(\uD83D\uDC4D|\u2705|\u2714|\u2611|\uD83C\uDD97|\uD83D\uDC4C)/.test(String(emoji))) return 'reaksi ' + emoji + ' bukan tanda diambil (yang diterima: \uD83D\uDC4D \u2705 \u2714 \u2611 \uD83C\uDD97 \uD83D\uDC4C), diabaikan';
  const r = tmRead_(GM_SH_PR).filter(x => (!grup || x.GRUP === grup) && String(x.KUNCI || '').indexOf('"' + idPesan + '"') >= 0).pop();
  if (!r) return 'reaksi pada pesan yang bukan data PR, diabaikan';
  return gmKunci(() => {
    tmUpdateRows_(GM_SH_PR, x => x.ID === r.ID, { STATUS: 'DIAMBIL', REAKSI: 'YA', CATATAN: 'DIAMBIL (reaksi ' + emoji + ' di WhatsApp) - dihapus dari Baris 1' });
    const c = tmCidDigit_(r.CID), n = tmNorm_(r.NAMA), kk = String(r.KOORDINAT || '').trim();
    let hapus = 0;
    try {                                                    // sudah ditandai diambil di WhatsApp -> hilang dari Baris 1 (cocok lewat CID, koordinat, atau nama)
      const sh = tmSheet_(TM.SH.B1);
      if (sh && sh.getLastRow() >= 2) {
        const v = sh.getDataRange().getValues(), h = v[0].map(tmCanon_), iC = h.indexOf('CID'), iK = h.indexOf('KOORDINAT'), iN = h.indexOf('NAMA');
        for (let k = v.length - 1; k >= 1; k--) {
          const cocok = (c && iC >= 0 && tmCidDigit_(v[k][iC]) === c) || (kk && iK >= 0 && String(v[k][iK]).trim() === kk) || (n && iN >= 0 && tmNorm_(v[k][iN]) === n);
          if (cocok) { sh.deleteRow(k + 1); hapus++; }
        }
      }
    } catch (e) { Logger.log('reaksi hapus Baris 1: ' + e.message); }
    try { if (c && typeof ccStatusChatCid_ === 'function') ccStatusChatCid_(c, 'BERHENTI_DILAPOR'); } catch (e2) { /* abaikan */ }
    return 'reaksi ' + emoji + ': ditandai diambil, ' + hapus + ' baris dihapus dari Baris 1 (' + (r.NAMA || r.CID || r.ID) + ')';
  });
}
