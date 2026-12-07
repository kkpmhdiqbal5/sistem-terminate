/*****************************************************************
 * ChatBaru.gs  -  tambahan Chat Client (file BARU di Apps Script, nama bebas: ChatBaru)
 * Isi: cek koneksi webhook, lokasi (Sherlock), ubah status lanjut/berhenti, pengingat, kuota harian.
 * Butuh Terminate.gs dan ChatClient.gs versi terbaru.
 *****************************************************************/
const CB = { MAX_INGAT: 3, JEDA_JAM: 8, SH_HOOK: 'WEBHOOK LOG' };

/* ---------- kuota harian (semua akun): pesan awal + pengingat ---------- */
function ccSisaHari_() {
  const v = Number(PropertiesService.getScriptProperties().getProperty('KUOTA_' + tmIso_(new Date()))) || 0;
  return Math.max(0, CC.MAX_HARI - v);
}
// shortcut: kunci KUOTA_tanggal lama tidak dihapus (kecil), bersihkan manual bila perlu
function ccPakaiKuota_(n) {
  const p = PropertiesService.getScriptProperties(), k = 'KUOTA_' + tmIso_(new Date());
  p.setProperty(k, String((Number(p.getProperty(k)) || 0) + n));
}

/* ---------- log webhook (untuk "Cek koneksi balasan") ---------- */
function ccHookLog_(phone, isi, hasil) {
  try {
    const sh = tmSheetEnsure_(CB.SH_HOOK, ['WAKTU', 'PHONE', 'ISI', 'HASIL']);
    tmAppendObj_(sh, { WAKTU: new Date(), PHONE: phone, ISI: String(isi || '').slice(0, 200), HASIL: String(hasil || '').slice(0, 200) });
    if (sh.getLastRow() > 400) sh.deleteRows(2, 200);
  } catch (e) { Logger.log('hook log: ' + e.message); }
}
function ccDiag_() {
  const sec = ccProp_('WA_HOOK_SECRET'), e = ccApiPilih_('CHAT_CLIENT', 'WA'), gw = typeof ccChatSiap_ === 'function' && !!(CC_GW_USER && typeof gwuAda_ === 'function' && gwuAda_(CC_GW_USER, 'CHAT_CLIENT'));
  let device = gw ? 'Chat client lewat WhatsApp saya (gateway), sudah tersambung.' : e ? '' : 'Belum ada WhatsApp berfungsi "Chat client".';
  if (e && !gw) {
    try {
      const res = UrlFetchApp.fetch('https://api.fonnte.com/device', { method: 'post', headers: { Authorization: e.token }, muteHttpExceptions: true });
      const j = JSON.parse(res.getContentText());
      device = j.status === false ? 'Token ditolak Fonnte: ' + (j.reason || '') : 'Perangkat: ' + (j.device_status || j.status || '?') + (j.device ? ' (' + j.device + ')' : '');
    } catch (x) { device = 'Tidak bisa cek perangkat Fonnte: ' + x.message; }
  }
  const log = tmRead_(CB.SH_HOOK).slice(-8).reverse().map(r => ({ waktu: tmWaktuTxt_(r.WAKTU), phone: String(r.PHONE || ''), isi: String(r.ISI || ''), hasil: String(r.HASIL || '') }));
  const masuk = tmRead_(CC.SH.LOG).filter(r => r.ARAH === 'IN').length;
  return { status: 'success', masuk: masuk, hook: !!sec, url: ScriptApp.getService().getUrl(), device: device, sisaHari: ccSisaHari_(), log: log };
}

/* ---------- lokasi / Sherlock ---------- */
function ccLokasi_(m) {
  const lok = String(m.lokasi || '').trim();
  const koor = s => { const x = String(s).match(/(-?\d{1,2}\.\d{3,})\s*[,;]\s*(-?\d{2,3}\.\d{3,})/); return x ? 'https://maps.google.com/?q=' + x[1] + ',' + x[2] : ''; };
  if (lok) return koor(lok) || (/^https?:/i.test(lok) ? lok.slice(0, 300) : '');
  const t = String(m.pesan || '');
  const u = t.match(/https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps|(?:www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)\S*/i);
  return u ? u[0].slice(0, 300) : koor(t);
}
// tulis nilai ke kolom (mis. SHERLOCK) pada Full Data, target, Baris 1 untuk CID itu
function ccTulisKolom_(cid, kolom, nilai) {
  [TM.SH.FULL, TM.SH.TARGET, TM.SH.B1].forEach(nm => {
    try {
      const X = tmBacaCid_(nm), hit = X.list.filter(x => x.cid === cid);
      if (!hit.length) return;
      const col = tmColByLabel_(X.sh, kolom);
      hit.forEach(x => X.sh.getRange(x.row, col).setValue(nilai));
    } catch (e) { Logger.log('tulis ' + kolom + ' ' + nm + ': ' + e.message); }
  });
}
function ccTerimaLokasi_(m, row, lok, setS, balas, cid) {
  tmLogChat_(m.phone, cid, 'IN', '[lokasi] ' + lok);
  setS(String(row.STATUS), { SHERLOCK: lok });
  ccTulisKolom_(cid, 'SHERLOCK', lok);
  const siap = ccOtoB1_(cid);                                  // foto rumah + lokasi sudah lengkap -> otomatis masuk Baris 1
  balas(siap ? 'Terima kasih, lokasi dan foto rumah sudah lengkap. Teknisi kami akan segera menghubungi/datang untuk pengambilan perangkat. 🙏'
    : row.FOTORUMAH ? 'Terima kasih, lokasi rumah sudah kami terima. 🙏'
    : 'Terima kasih, lokasi rumah sudah kami terima. Mohon kirim juga *foto rumah* (tampak depan) ya. 🙏');
}
// foto rumah + lokasi sudah lengkap?
function ccCekSiapB1_(cid) {
  const row = tmRead_(CC.SH.CHAT).filter(r => tmCidDigit_(r.CID) === cid).pop();
  return !!(row && row.FOTORUMAH && row.SHERLOCK && ['MINTA_FOTO', 'FOTO_DITERIMA', 'BERHENTI', 'SIAP_DIAMBIL'].indexOf(String(row.STATUS)) >= 0);
}
// lengkap -> otomatis masuk Baris 1 (siap diambil teknisi). true bila client sudah / baru masuk Baris 1
function ccOtoB1_(cid) { return ccCekSiapB1_(cid) && ccMasukB1_(cid); }

/* ---------- Baris 3: client yang LANJUT berlangganan; menunggu bukti, lalu diambil superadmin untuk dibuat laporan ---------- */
const CB_B3_KEYS = ['NAMA', 'CID', 'ODP', 'POP', 'PHONE', 'FOTOBUKTI', 'WAKTU', 'KET'];
function ccB3Masuk_(row, cid, ket, bukti) {
  try {
    tmUpsertCid_(TM.SH.B3, CB_B3_KEYS, { NAMA: row.NAMA, CID: cid, ODP: row.ODP, POP: tmPop_(row.POP), PHONE: String(row.PHONE || ''), FOTOBUKTI: bukti || row.FOTOBUKTI || '', WAKTU: new Date(), KET: ket });
  } catch (e) { Logger.log('Baris 3: ' + e.message); }
}
// dipanggil admin: masukkan client berhenti ke Baris 1 (siap diambil)
function ccMasukB1_(cid) {
  const row = tmRead_(CC.SH.CHAT).filter(r => tmCidDigit_(r.CID) === cid).pop();
  if (!row || !row.FOTORUMAH || !row.SHERLOCK) return false;
  try {
    let sudah = false; try { sudah = tmBacaCid_(TM.SH.B1).list.some(x => x.cid === cid); } catch (e) { sudah = false; }
    if (!sudah) {
      const src = tmRead_(TM.SH.FULL).concat(tmRead_(TM.SH.TARGET)).filter(r => tmCidDigit_(r.CID) === cid)[0] || {};
      const sh = tmSheetEnsure_(TM.SH.B1, ['NAMA', 'CID', 'ODP', 'POP']);
      const ada = tmHeaders_(sh).map(tmCanon_), obj = {};
      Object.keys(src).forEach(k => { if (k !== '_row' && ada.indexOf(k) >= 0) obj[k] = src[k]; });   // hanya kolom yang sudah ada di Baris 1
      Object.assign(obj, { NAMA: src.NAMA || row.NAMA, CID: cid, ODP: src.ODP || row.ODP, POP: src.POP || row.POP, FOTORUMAH: row.FOTORUMAH, SHERLOCK: row.SHERLOCK });
      tmAppendObj_(sh, obj);
    }
    tmUpdateRows_(CC.SH.CHAT, r => tmCidDigit_(r.CID) === cid, { STATUS: 'SIAP_DIAMBIL' });
    if (!sudah) ccNotif_('✅ Client berhenti siap diambil (masuk Baris 1)\nNama : ' + (row.NAMA || '-') + '\nCID : ' + cid);
    return true;
  } catch (e) { Logger.log('B1: ' + e.message); return false; }
}

/* ---------- ubah status (kotak centang) ---------- */
const CB_PAUSE = () => Utilities.sleep(2500 + Math.floor(Math.random() * 3500));
function ccSalam_() { const h = Number(Utilities.formatDate(new Date(), TM.TZ, 'H')); return h < 11 ? 'pagi' : h < 15 ? 'siang' : h < 18 ? 'sore' : 'malam'; }
function ccItems_(d) { return (Array.isArray(d.items) ? d.items : []).slice(0, CC.MAX_KIRIM).map(x => ({ phone: String(x.phone || '').trim(), cid: tmCidDigit_(x.cid) })).filter(x => x.phone); }
function ccUbahStatus_(d, au) {
  const st = String(d.status || '').toUpperCase();
  if (['LANJUT_DILAPOR', 'BERHENTI_DILAPOR', 'SALAH_NOMOR'].indexOf(st) >= 0) return ccTandaiManual_(d, au, st);
  if (['LANJUT', 'BERHENTI'].indexOf(st) < 0) return tmErr_('Status tidak dikenal.');
  const items = ccItems_(d); if (!items.length) return tmErr_('Pilih client dulu.');
  const kirim = d.kirim !== false, mulai = Date.now();
  const sh = tmSheetEnsure_(CC.SH.CHAT, CC_KEYS_CHAT); tmEnsureCols_(sh, CC_KEYS_CHAT);
  let diubah = 0, terkirim = 0; const catatan = [];
  items.forEach(it => {
    const row = ccBarisChat_(it.phone, it.cid);
    if (!row || !it.cid) { catatan.push(it.phone + ': data tidak ditemukan'); return; }
    const baru = st === 'LANJUT' ? 'MINTA_BUKTI' : (row.FOTORUMAH && row.SHERLOCK ? 'SIAP_DIAMBIL' : 'MINTA_FOTO');
    const sama = r => String(r.PHONE) === it.phone && tmCidDigit_(r.CID) === it.cid;
    tmUpdateRows_(CC.SH.CHAT, sama, { STATUS: baru, JMLINGAT: 0 });
    if (st === 'LANJUT') {                       // lanjut: keluar dari Baris 1, masuk Baris 3 (superadmin yang mengambilnya untuk dibuat laporan)
      try {
        tmHapusCid_(TM.SH.B1, it.cid);
        ccB3Masuk_(row, it.cid, 'Client masih mau lanjut berlangganan (diubah admin ' + au.user + '), menunggu foto bukti');
      } catch (e) { catatan.push(it.cid + ': gagal pindah sheet'); }
    }
    tmLogChat_(it.phone, it.cid, 'OUT', '[admin ' + au.user + ' mengubah status: ' + st + ']');
    diubah++;
    if (!kirim || baru === 'SIAP_DIAMBIL') return;
    if (Date.now() - mulai > CC.MAKS_DETIK * 1000) { catatan.push(it.cid + ': waktu habis, pesan tidak dikirim'); return; }
    const nama = row.NAMA || 'Pelanggan';
    const teks = st === 'LANJUT'
      ? 'Terima kasih Bapak/Ibu ' + nama + ', sudah kami catat masih lanjut berlangganan 🙏 Biar datanya lengkap, boleh kirim *foto bukti* (misalnya bukti bayar atau tagihan yang terlihat nama dan CID-nya) ya.'
      : 'Baik, terima kasih infonya. ' + CC_MINTA_FOTO + ' Kalau bisa sekalian *share lokasinya* lewat WhatsApp (ikon + lalu Lokasi) ya.';
    const r = waKirim_(it.phone, teks, 'CHAT_CLIENT');
    if (!r.ok) { catatan.push(it.cid + ': gagal kirim (' + r.msg + ')'); return; }
    tmUpdateRows_(CC.SH.CHAT, sama, { WAKTUKIRIM: new Date(), PESANTERAKHIR: teks.slice(0, 120) });
    tmLogChat_(it.phone, it.cid, 'OUT', teks); ccTahanBot_(it.phone); terkirim++; CB_PAUSE();
  });
  return { status: 'success', diubah: diubah, terkirim: terkirim, message: diubah + ' client diubah ke ' + st + (kirim ? ', ' + terkirim + ' pesan permintaan terkirim' : '') + '.' + (catatan.length ? ' Catatan: ' + catatan.slice(0, 6).join('; ') : '') };
}

/* ---------- ingatkan lagi (sopan, kalimat tidak diulang) ---------- */
function ccVarian_(st, nama, row) {
  const s = ccSalam_(), n = nama || 'Pelanggan';
  if (st === 'MINTA_FOTO') {
    const kurang = (row.FOTORUMAH ? '' : '*foto rumah* (tampak depan)') + (!row.FOTORUMAH && !row.SHERLOCK ? ' dan ' : '') + (row.SHERLOCK ? '' : '*lokasi rumah* (share lokasi WhatsApp)');
    return ['Selamat ' + s + ' Bapak/Ibu ' + n + ', mohon maaf mengganggu. Agar teknisi mudah menemukan rumah, kami masih menunggu ' + kurang + ' dari Bapak/Ibu. Terima kasih banyak 🙏',
      'Permisi Bapak/Ibu ' + n + ', jika berkenan mohon dikirimkan ' + kurang + ' ya, supaya proses pengambilan perangkat berjalan lancar. Terima kasih atas bantuannya 🙏',
      'Halo Bapak/Ibu ' + n + ', kami masih membutuhkan ' + kurang + ' untuk melengkapi data. Mohon sempatkan mengirimnya ketika ada waktu. Terima kasih 🙏',
      'Bapak/Ibu ' + n + ', sekadar mengingatkan dengan hormat: ' + kurang + ' belum kami terima. Mohon bantuannya, terima kasih 🙏'];
  }
  if (st === 'MINTA_BUKTI' || st === 'LANJUT') {
    return ['Selamat ' + s + ' Bapak/Ibu ' + n + ', mohon maaf mengganggu. Kami masih menunggu *foto bukti* langganan (misalnya bukti pembayaran/tagihan dengan nama dan CID terlihat). Terima kasih 🙏',
      'Permisi Bapak/Ibu ' + n + ', jika berkenan mohon kirimkan foto bukti pembayaran/tagihan Bapak/Ibu ya, untuk melengkapi data kami. Terima kasih banyak 🙏',
      'Halo Bapak/Ibu ' + n + ', data Bapak/Ibu tinggal menunggu foto bukti. Mohon dikirim saat sempat ya. Terima kasih atas kerja samanya 🙏'];
  }
  return ['Selamat ' + s + ' Bapak/Ibu ' + n + ', mohon maaf mengganggu. Kami hanya ingin memastikan sekali lagi, apakah layanan internet ION Network masih akan dilanjutkan? Cukup balas *LANJUT* atau *TIDAK*. Terima kasih 🙏',
    'Permisi Bapak/Ibu ' + n + ', jika berkenan mohon konfirmasinya: layanan WiFi Bapak/Ibu mau diteruskan atau dihentikan? Balas *LANJUT* / *TIDAK* saja. Terima kasih banyak 🙏',
    'Halo Bapak/Ibu ' + n + ', kami menunggu kabar terkait langganan internetnya. Mohon sempatkan membalas *LANJUT* atau *TIDAK* agar data kami tepat. Terima kasih atas waktunya 🙏',
    'Mohon maaf mengulang, Bapak/Ibu ' + n + '. Supaya tim kami tidak salah langkah, boleh dikonfirmasi status langganannya (*LANJUT* atau *TIDAK*)? Terima kasih 🙏',
    'Bapak/Ibu ' + n + ', terima kasih atas kesediaannya. Kami masih menunggu konfirmasi langganan Bapak/Ibu, cukup balas satu kata: *LANJUT* atau *TIDAK*. 🙏'];
}
function ccIngatkan_(d, au) {
  const items = ccItems_(d); if (!items.length) return tmErr_('Pilih client dulu.');
  const sh = tmSheetEnsure_(CC.SH.CHAT, CC_KEYS_CHAT); tmEnsureCols_(sh, CC_KEYS_CHAT);
  const mulai = Date.now(); let terkirim = 0; const lewat = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i], row = ccBarisChat_(it.phone, it.cid), nama = row && row.NAMA || it.cid;
    const skip = w => lewat.push(nama + ': ' + w);
    if (!row || !it.cid) { skip('data tidak ditemukan'); continue; }
    if (String(row.AMBILALIH || '').toUpperCase() === 'YA') { skip('sedang ditangani admin'); continue; }
    const st = String(row.STATUS);
    if (CC.AKTIF.indexOf(st) < 0) { skip('tidak sedang menunggu balasan (' + st + ')'); continue; }
    const n = Number(row.JMLINGAT) || 0;
    if (n >= CB.MAX_INGAT) { skip('sudah ' + CB.MAX_INGAT + 'x diingatkan'); continue; }
    const t = ccTerakhirMs_(row);
    if (t && Date.now() - t < CB.JEDA_JAM * 3600 * 1000) { skip('belum ' + CB.JEDA_JAM + ' jam sejak pesan terakhir'); continue; }
    if (Date.now() - mulai > CC.MAKS_DETIK * 1000) { skip('waktu habis'); break; }
    const pernah = ccRiwayat_(it.phone, 40).filter(x => x.dari === 'kami').map(x => x.isi);
    const pilih = ccVarian_(st, row.NAMA, row);
    const baru = pilih.filter(v => !pernah.some(p => p.indexOf(v.slice(v.indexOf(',') + 1, v.indexOf(',') + 40)) >= 0));   // jangan pakai kalimat yang sudah terkirim
    const daftar = baru.length ? baru : pilih;
    const teks = daftar[n % daftar.length];
    const r = waKirim_(it.phone, teks, 'CHAT_CLIENT');
    if (!r.ok) { skip('gagal kirim (' + r.msg + ')'); if (/token|disconnect|device/i.test(r.msg)) break; continue; }
    tmUpdateRows_(CC.SH.CHAT, x => String(x.PHONE) === it.phone && tmCidDigit_(x.CID) === it.cid, { JMLINGAT: n + 1, WAKTUINGAT: new Date(), PESANTERAKHIR: teks.slice(0, 120) });
    tmLogChat_(it.phone, it.cid, 'OUT', teks); ccTahanBot_(it.phone); terkirim++;
    if (i < items.length - 1) CB_PAUSE();
  }
  return { status: 'success', terkirim: terkirim, dilewati: lewat, message: 'Pengingat terkirim ' + terkirim + ' dari ' + items.length + '.' + (lewat.length ? ' Dilewati: ' + lewat.slice(0, 8).join('; ') : '') };
}

/* ---------- Dashboard: verifikasi 2 tahap per client berhenti ---------- */
// Tahap 1 = verifikasi keputusan berhenti (bukti dari chat client). Tahap 2 = verifikasi hasil pengambilan (data tim terminate).
function ccJejakVerif_(au) { return au.user + ' | ' + Utilities.formatDate(new Date(), TM.TZ, 'dd/MM/yyyy HH:mm'); }
function ccVerifInfo_(d) {
  const cids = (Array.isArray(d.cids) ? d.cids : []).map(tmCidDigit_).filter(Boolean).slice(0, 500);
  const chat = {}; tmRead_(CC.SH.CHAT).forEach(r => { const c = tmCidDigit_(r.CID); if (c) chat[c] = r; });
  const ambil = {};
  tmRead_(TM.SH.LOG).filter(r => r.JENIS === 'TERMINATE').forEach(r => { ambil[tmCidDigit_(r.CID)] = r; });
  const out = {};
  cids.forEach(c => {
    const r = chat[c] || {}, a = ambil[c];
    out[c] = { chat: String(r.STATUS || ''), foto: String(r.FOTORUMAH || ''), sherlock: String(r.SHERLOCK || ''), balasan: String(r.PESANTERAKHIR || ''),
      v1: String(r.VERIFSTOP || ''), v2: String(r.VERIFAMBIL || ''),
      ambil: a ? { sn: String(a.SN || ''), psn: String(a.PSN || ''), foto: String(a.FOTO || ''), waktu: tmWaktuTxt_(a.WAKTU), oleh: String(a.ADMIN || '') } : null };
  });
  return { status: 'success', data: out };
}
function ccVerifSet_(cid, kolom, nilai) {
  const sh = tmSheetEnsure_(CC.SH.CHAT, CC_KEYS_CHAT); tmEnsureCols_(sh, CC_KEYS_CHAT);
  const n = tmUpdateRows_(CC.SH.CHAT, r => tmCidDigit_(r.CID) === cid, Object.fromEntries([[kolom, nilai]]));
  if (kolom === 'VERIFAMBIL' && typeof gmPrReaksi_ === 'function') gmPrReaksi_(cid, '');   // 👍 di grup PR
  try { const X = tmBacaCid_(TM.SH.B1), hit = X.list.filter(x => x.cid === cid); if (hit.length) { const col = tmColByLabel_(X.sh, kolom === 'VERIFSTOP' ? 'VERIF BERHENTI' : 'VERIF AMBIL'); hit.forEach(x => X.sh.getRange(x.row, col).setValue(nilai)); } } catch (e) { /* Baris 1 tidak ada / tanpa CID */ }
  return n;
}
function ccVerifBerhenti_(d, au) {
  const cid = tmCidDigit_(d.cid); if (!cid) return tmErr_('CID kosong.');
  const r = tmRead_(CC.SH.CHAT).filter(x => tmCidDigit_(x.CID) === cid).pop();
  if (!r) return tmErr_('Client ini belum punya riwayat chat. Tahap 1 butuh bukti dari chat client.');
  if (['LANJUT', 'MINTA_BUKTI', 'BUKTI_DITERIMA'].indexOf(String(r.STATUS)) >= 0) return tmErr_('Client ini berstatus lanjut, bukan berhenti.');
  if (d.tolak) { tmUpdateRows_(CC.SH.CHAT, x => tmCidDigit_(x.CID) === cid, { STATUS: 'PERLU_ADMIN' }); tmLogChat_(String(r.PHONE), cid, 'OUT', '[verif berhenti DITOLAK oleh ' + au.user + ']'); return { status: 'success', message: 'Ditandai perlu ditinjau admin.' }; }
  ccVerifSet_(cid, 'VERIFSTOP', ccJejakVerif_(au));
  tmLogChat_(String(r.PHONE), cid, 'OUT', '[verif berhenti oleh ' + au.user + ']');
  return { status: 'success', message: 'Tahap 1 terverifikasi.' };
}
function ccVerifAmbil_(d, au) {
  const cid = tmCidDigit_(d.cid); if (!cid) return tmErr_('CID kosong.');
  const a = tmRead_(TM.SH.LOG).filter(r => r.JENIS === 'TERMINATE' && tmCidDigit_(r.CID) === cid).pop();
  if (!a && !d.tanpa) return tmErr_('Belum ada laporan pengambilan dari tim terminate untuk CID ini.');
  ccVerifSet_(cid, 'VERIFAMBIL', (d.tanpa ? 'TANPA VERIF | ' : '') + ccJejakVerif_(au));
  return { status: 'success', message: d.tanpa ? 'Ditandai sudah diambil (tanpa verifikasi).' : 'Tahap 2 terverifikasi.' };
}

/* ---------- daftar tujuan WhatsApp bernama (dipakai semua akun) ---------- */
function ccTujuanList_() { try { const a = JSON.parse(ccProp_('TUJUAN_LIST') || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
function ccTujuanSimpan_(d) {
  const nama = String(d.nama || '').trim().slice(0, 40), mentah = String(d.nomor || '').trim();
  const nomor = /@g\.us$/i.test(mentah) ? mentah : ccNoHp_(mentah);
  if (!nama) return tmErr_('Nama wajib diisi.');
  if (!nomor) return tmErr_('Nomor / ID grup tidak valid.');
  const lama = ccTujuanList_(), pernah = lama.filter(x => String(x.nama).toLowerCase() === nama.toLowerCase())[0];
  const a = lama.filter(x => String(x.nama).toLowerCase() !== nama.toLowerCase());
  a.push({ nama: nama, nomor: nomor, sumber: !!(pernah && pernah.sumber) });
  if (a.length > 100) return tmErr_('Maksimal 100 tujuan tersimpan. Hapus yang tidak dipakai.');
  PropertiesService.getScriptProperties().setProperty('TUJUAN_LIST', JSON.stringify(a));
  return { status: 'success', data: a, message: 'Tersimpan: ' + nama };
}
function ccTujuanHapus_(d) {
  const nama = String(d.nama || '').toLowerCase();
  const a = ccTujuanList_().filter(x => String(x.nama).toLowerCase() !== nama);
  PropertiesService.getScriptProperties().setProperty('TUJUAN_LIST', JSON.stringify(a));
  return { status: 'success', data: a };
}
// tandai / lepas grup sebagai SUMBER data masuk (laporan & file DOCX dibaca otomatis)
function ccTujuanSumber_(d) {
  const nomor = String(d.nomor || '').toLowerCase();
  const a = ccTujuanList_(); let ada = false;
  a.forEach(x => { if (String(x.nomor).toLowerCase() === nomor) { if (d.nyala !== undefined) x.sumber = !!d.nyala; if (d.tugas) x.tugas = ['SEMUA', 'TERMINATE', 'CLIENT', 'PR'].indexOf(d.tugas) >= 0 ? d.tugas : 'SEMUA'; ada = true; } });
  if (!ada) return tmErr_('Tujuan tidak ditemukan.');
  PropertiesService.getScriptProperties().setProperty('TUJUAN_LIST', JSON.stringify(a));
  return { status: 'success', data: a, message: d.tugas && d.nyala === undefined ? 'Tugas grup disimpan.' : (d.nyala ? 'Grup ini sekarang dibaca otomatis.' : 'Grup ini tidak lagi dibaca.') };
}

// penanda manual tanpa mengirim pesan: sudah dilaporkan (lanjut / berhenti) atau salah nomor
function ccTandaiManual_(d, au, st) {
  const items = ccItems_(d); if (!items.length) return tmErr_('Pilih client dulu.');
  const sh = tmSheetEnsure_(CC.SH.CHAT, CC_KEYS_CHAT); tmEnsureCols_(sh, CC_KEYS_CHAT);
  let n = 0;
  items.forEach(it => {
    const sama = r => String(r.PHONE) === it.phone && tmCidDigit_(r.CID) === it.cid;
    if (tmUpdateRows_(CC.SH.CHAT, sama, { STATUS: st, WAKTUBALAS: new Date() })) { n++; tmLogChat_(it.phone, it.cid, 'OUT', '[admin ' + au.user + ' menandai: ' + st + ']'); }
  });
  return { status: 'success', diubah: n, message: n + ' client ditandai ' + st.replace('_', ' ').toLowerCase() + '.' };
}

/* ---------- admin membalas client langsung dari halaman percakapan ---------- */
function ccBalas_(d, au) {
  const phone = String(d.phone || '').trim(), teks = String(d.teks || '').trim();
  if (!phone) return tmErr_('Nomor kosong.');
  if (!teks) return tmErr_('Pesan kosong.');
  if (teks.length > 900) return tmErr_('Pesan terlalu panjang (maks 900 huruf).');
  const cid = tmCidDigit_(d.cid), row = ccBarisChat_(phone, cid);
  if (!row) return tmErr_('Nomor ini belum ada di daftar chat client.');
  // membalas client yang sudah menulis tidak dihitung dalam batas harian (batas hanya untuk chat yang kita mulai)
  const r = waKirim_(phone, teks, 'CHAT_CLIENT');
  if (!r.ok) return tmErr_('Gagal kirim: ' + r.msg);
  tmLogChat_(phone, cid, 'OUT', teks); ccTahanBot_(phone);
  tmUpdateRows_(CC.SH.CHAT, x => String(x.PHONE) === phone && tmCidDigit_(x.CID) === cid, { PESANTERAKHIR: teks.slice(0, 120), WAKTUKIRIM: new Date() });
  return { status: 'success', message: 'Terkirim.', sisaHari: ccSisaHari_() };
}

/* ---------- segarkan status dari balasan client yang sudah tercatat di CHAT LOG (tanpa mengirim pesan apa pun) ---------- */
function ccSegarkan_(d, au) {
  const log = {}; tmRead_(CC.SH.LOG).forEach(r => { const p = String(r.PHONE || ''); if (p) (log[p] = log[p] || []).push(r); });
  const rows = tmRead_(CC.SH.CHAT).filter(r => tmCidDigit_(r.CID) && ['MENUNGGU_BALASAN', 'PERLU_ADMIN'].indexOf(String(r.STATUS)) >= 0);
  const h = { dicek: 0, lanjut: 0, berhenti: 0, stop: 0, tanya: 0, tanpaBalasan: 0 };
  const mulai = Date.now(); let ai = 0;
  for (let i = 0; i < rows.length; i++) {
    if (Date.now() - mulai > CC.MAKS_DETIK * 1000) break;
    const r = rows[i], phone = String(r.PHONE), cid = tmCidDigit_(r.CID), kirim = r.WAKTUKIRIM instanceof Date ? r.WAKTUKIRIM.getTime() : 0;
    const masuk = (log[phone] || []).filter(x => x.ARAH === 'IN' && x.WAKTU instanceof Date && x.WAKTU.getTime() >= kirim && !/^\[foto\]$/.test(String(x.ISI || '').trim()));
    if (!masuk.length) { h.tanpaBalasan++; continue; }
    h.dicek++;
    const teks = masuk.map(x => String(x.ISI || '')).join(' \n ').slice(0, 600);
    const hasil = (ai++ < 40 ? ccAI_(ccRiwayat_(phone, 6), teks) : null) || ccRule_(teks);
    const sama = x => String(x.PHONE) === phone && tmCidDigit_(x.CID) === cid, waktu = masuk[masuk.length - 1].WAKTU, ringkas = teks.slice(0, 120);
    if (hasil.intent === 'LANJUT') {
      tmUpdateRows_(CC.SH.CHAT, sama, { STATUS: 'LANJUT', WAKTUBALAS: waktu, PESANTERAKHIR: ringkas });
      ccB3Masuk_(r, cid, 'Client masih mau lanjut berlangganan (via chat WA), menunggu foto bukti');
      h.lanjut++;
    } else if (hasil.intent === 'BERHENTI') {
      tmUpdateRows_(CC.SH.CHAT, sama, { STATUS: 'MINTA_FOTO', WAKTUBALAS: waktu, PESANTERAKHIR: ringkas }); h.berhenti++;   // foto & lokasi diminta admin lewat tombol "Ubah ke BERHENTI"
    } else if (hasil.intent === 'STOP_CHAT') {
      tmUpdateRows_(CC.SH.CHAT, sama, { STATUS: 'STOP', WAKTUBALAS: waktu, PESANTERAKHIR: ringkas }); h.stop++;
    } else {
      tmUpdateRows_(CC.SH.CHAT, sama, { STATUS: 'PERLU_ADMIN', WAKTUBALAS: waktu, PESANTERAKHIR: ringkas }); h.tanya++;
    }
  }
  tmLogChat_('', '', 'OUT', '[admin ' + au.user + ' menyegarkan status dari balasan]');
  return { status: 'success', hasil: h, message: h.dicek + ' client punya balasan tercatat: ' + h.lanjut + ' lanjut, ' + h.berhenti + ' berhenti, ' + h.stop + ' minta stop, ' + h.tanya + ' perlu dibaca admin. ' + h.tanpaBalasan + ' belum ada balasan tercatat. Tidak ada pesan yang dikirim.' };
}

/* ---------- otomatisasi: bukti diterima -> laporan; sudah diambil / dilapor -> status chat ikut ---------- */
// ubah status client di CHAT CLIENT berdasarkan CID (dipakai saat tim terminate / grup melaporkan)
function ccStatusChatCid_(cid, st) {
  try {
    const c = tmCidDigit_(cid); if (!c) return 0;
    return tmUpdateRows_(CC.SH.CHAT, r => tmCidDigit_(r.CID) === c && ['STOP', 'SALAH_NOMOR'].indexOf(String(r.STATUS)) < 0, { STATUS: st, WAKTUBALAS: new Date() });
  } catch (e) { Logger.log('status chat: ' + e.message); return 0; }
}
// client lanjut + foto bukti diterima -> otomatis masuk laporan (LOG TERMINATE jenis LANJUT, foto = bukti)
function ccLaporLanjut_(row, cid, linkBukti, admin) {
  if (typeof gmProses_ !== 'function') return 'GrupMasuk.gs belum dipasang';
  try {
    const h = gmProses_([{ jenis: 'LANJUT', nama: String(row.NAMA || ''), cid: cid, odp: '', pop: tmPop_(row.POP), sn: '', psn: '', ket: '', tanggal: '' }], linkBukti,
      { langsung: true, admin: admin || 'BOT WA', verif: 'DARI CHAT CLIENT (bukti foto)', sumber: 'CHAT_CLIENT' });     // admin = superadmin yang mengambil dari Baris 3 (laporannya jadi miliknya)
    if (h.masuk || h.dobel) tmHapusCid_(TM.SH.B3, cid);                   // sudah masuk laporan: keluar dari Baris 3
    return gmRingkas_(h);
  } catch (e) { Logger.log('lapor lanjut: ' + e.message); return 'gagal: ' + e.message; }
}

/* ---------- admin memasukkan client yang sudah ada bukti ke data laporan (per data / beberapa sekaligus) ---------- */
function ccMasukLaporan_(d, au) {
  const items = Array.isArray(d.items) && d.items.length ? d.items : [{ phone: d.phone, cid: d.cid }];
  let ok = 0; const lewat = [];
  items.slice(0, 50).forEach(it => {
    const phone = String(it.phone || '').trim(), cid = tmCidDigit_(it.cid), row = phone && cid ? ccBarisChat_(phone, cid) : null, nama = row && row.NAMA || cid;
    if (!row) { lewat.push(nama + ': data tidak ditemukan'); return; }
    const st = String(row.STATUS);
    if (['LANJUT', 'MINTA_BUKTI', 'BUKTI_DITERIMA'].indexOf(st) >= 0) {
      if (au.role !== 'ADMIN') { lewat.push(nama + ': laporan client lanjut diambil superadmin dari Baris 3'); return; }
      if (!row.FOTOBUKTI) { lewat.push(nama + ': belum ada foto bukti'); return; }
      const h = ccLaporLanjut_(row, cid, String(row.FOTOBUKTI), au.user); ccStatusChatCid_(cid, 'LANJUT_DILAPOR');
      tmLogChat_(phone, cid, 'OUT', '[admin ' + au.user + ' memasukkan ke laporan: lanjut] ' + h); ok++;
    } else if (['MINTA_FOTO', 'FOTO_DITERIMA', 'BERHENTI', 'SIAP_DIAMBIL'].indexOf(st) >= 0) {
      if (!row.FOTORUMAH || !row.SHERLOCK) { lewat.push(nama + ': foto rumah / lokasi belum lengkap'); return; }
      if (ccMasukB1_(cid)) { tmLogChat_(phone, cid, 'OUT', '[admin ' + au.user + ' memasukkan ke laporan: Baris 1]'); ok++; } else lewat.push(nama + ': gagal masuk Baris 1');
    } else lewat.push(nama + ': status ' + st + ' tidak bisa dilaporkan');
  });
  return { status: ok ? 'success' : 'error', diubah: ok, dilewati: lewat, message: ok + ' data dimasukkan ke laporan.' + (lewat.length ? ' Dilewati: ' + lewat.slice(0, 5).join('; ') : '') };
}
// admin mengambil alih chat: bot berhenti membalas client ini (pesan tetap dicatat)
function ccAmbilAlih_(d, au) {
  const phone = String(d.phone || '').trim(), cid = tmCidDigit_(d.cid);
  if (!phone) return tmErr_('Nomor kosong.');
  const ambil = d.ambil !== false;
  const n = tmUpdateRows_(CC.SH.CHAT, r => String(r.PHONE) === phone && (!cid || tmCidDigit_(r.CID) === cid), { AMBILALIH: ambil ? 'YA' : '' });
  if (!n) return tmErr_('Client tidak ditemukan.');
  tmLogChat_(phone, cid, 'OUT', '[admin ' + au.user + (ambil ? ' mengambil alih chat ini (bot berhenti membalas)]' : ' mengembalikan chat ini ke bot]'));
  return { status: 'success', message: ambil ? 'Chat diambil alih admin. Bot tidak akan membalas client ini.' : 'Chat dikembalikan ke bot.' };
}

/* ---------- admin mengisi manual foto rumah + lokasi (Sherlock) dari client yang tidak tertangkap sistem ---------- */
function ccBuktiManual_(d, au) {
  const phone = String(d.phone || '').trim(), cid = tmCidDigit_(d.cid);
  if (!phone || !cid) return tmErr_('Client tidak dikenali (nomor / CID kosong).');
  const row = ccBarisChat_(phone, cid); if (!row) return tmErr_('Client tidak ditemukan di daftar chat.');
  const lokIn = String(d.lokasi || '').trim(), foto = String(d.foto || '');
  if (['LANJUT', 'MINTA_BUKTI', 'BUKTI_DITERIMA'].indexOf(String(row.STATUS)) >= 0) {     // client LANJUT: yang diisi foto bukti, bukan foto rumah/lokasi
    if (!foto) return tmErr_('Pilih foto bukti dulu.');
    let link = ''; try { link = tmSimpanFoto_(foto, 'BUKTI_' + cid); } catch (e) { return tmErr_(e.message); }
    tmUpdateRows_(CC.SH.CHAT, r => String(r.PHONE) === phone && tmCidDigit_(r.CID) === cid, { FOTOBUKTI: link, STATUS: 'BUKTI_DITERIMA', WAKTUBALAS: new Date() });
    ccB3Masuk_(row, cid, 'Foto bukti diisi admin ' + au.user + ': siap diambil superadmin untuk laporan', link);
    tmLogChat_(phone, cid, 'IN', '[admin ' + au.user + ' mengisi manual: foto bukti]');
    return { status: 'success', message: 'Foto bukti tersimpan. Client masuk Baris 3; superadmin menekan "Masukkan ke laporan" untuk membuat laporannya.' };
  }
  if (!lokIn && !foto) return tmErr_('Isi foto rumah atau lokasi dulu.');
  const lok = lokIn ? ccLokasi_({ lokasi: lokIn, pesan: lokIn }) : '';
  if (lokIn && !lok) return tmErr_('Lokasi tidak terbaca. Tempel tautan Google Maps atau koordinat (mis. -3.6012,99.0456).');
  const ubah = {};
  if (foto) {
    let link = ''; try { link = tmSimpanFoto_(foto, 'RUMAH_' + cid); } catch (e) { return tmErr_(e.message); }
    ubah.FOTORUMAH = link; ccTulisFotoRumah_(cid, link);
  }
  if (lok) { ubah.SHERLOCK = lok; ccTulisKolom_(cid, 'SHERLOCK', lok); }
  if (['SIAP_DIAMBIL', 'BERHENTI_DILAPOR'].indexOf(String(row.STATUS)) < 0) ubah.STATUS = 'MINTA_FOTO';   // jadi client berhenti agar bisa masuk Baris 1
  ubah.WAKTUBALAS = new Date();
  tmUpdateRows_(CC.SH.CHAT, r => String(r.PHONE) === phone && tmCidDigit_(r.CID) === cid, ubah);
  tmLogChat_(phone, cid, 'IN', '[admin ' + au.user + ' mengisi manual:' + (foto ? ' foto rumah' : '') + (lok ? ' lokasi' : '') + ']');
  const siap = ccOtoB1_(cid);
  return { status: 'success', siap: siap, message: siap ? 'Tersimpan. Foto & lokasi lengkap: client otomatis masuk Baris 1 (siap diambil).' : 'Tersimpan. ' + ((ubah.FOTORUMAH || row.FOTORUMAH) ? '' : 'Foto rumah ') + ((ubah.SHERLOCK || row.SHERLOCK) ? '' : 'Lokasi ') + 'masih kurang, belum masuk Baris 1.' };
}


/* ---------- Kesulitan bayar: tanya kapan bisa bayar, tagih ulang pada tanggal itu ---------- */
function ccTglIso_(v) {                                    // sel tanggal (Date / teks) -> 'yyyy-MM-dd' atau ''
  if (v instanceof Date) return Utilities.formatDate(v, TM.TZ, 'yyyy-MM-dd');
  const s = String(v || '').trim(); let m = /^(\d{4})-(\d\d)-(\d\d)/.exec(s); if (m) return m[1] + '-' + m[2] + '-' + m[3];
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(s); return m ? m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2) : '';
}
function ccTglJanjiOk_(v) {                                // tanggal janji sah: hari ini s/d 60 hari ke depan
  const iso = ccTglIso_(v); if (!iso) return '';
  const d = new Date(iso + 'T00:00:00Z'); if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return '';
  const f = n => Utilities.formatDate(new Date(Date.now() + n * 864e5), TM.TZ, 'yyyy-MM-dd');
  return iso >= f(0) && iso <= f(60) ? iso : '';
}
function ccTglIndo_(iso) { const p = String(iso).split('-'); return Number(p[2]) + ' ' + ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'][Number(p[1]) - 1]; }
function ccTglDariTeks_(t) {                               // cadangan tanpa AI: besok / lusa / minggu depan / N hari lagi / tanggal N
  t = String(t || '').toLowerCase();
  const f = n => Utilities.formatDate(new Date(Date.now() + n * 864e5), TM.TZ, 'yyyy-MM-dd');
  if (/\blusa\b/.test(t)) return f(2); if (/\bbesok\b/.test(t)) return f(1); if (/minggu\s+depan/.test(t)) return f(7);
  let m = /(\d{1,2})\s*hari\s*lagi/.exec(t); if (m) return f(Number(m[1]));
  m = /\b(?:tanggal|tgl)\s*(\d{1,2})\b/.exec(t); if (!m) return '';
  const hari = f(0).split('-').map(Number), n = Number(m[1]);
  let y = hari[0], b = hari[1]; if (n <= hari[2]) { b++; if (b > 12) { b = 1; y++; } }       // tanggal yang sudah lewat = bulan depan
  return y + '-' + ('0' + b).slice(-2) + '-' + ('0' + n).slice(-2);
}
function ccTagihJanji_() {                                 // dipanggil trigger harian pagi (pasangTriggerHarian)
  const hari = Utilities.formatDate(new Date(), TM.TZ, 'yyyy-MM-dd'), mulai = Date.now(); let n = 0;
  tmRead_(CC.SH.CHAT).forEach(r => {
    if (String(r.STATUS) !== 'JANJI_BAYAR' || String(r.AMBILALIH || '').toUpperCase() === 'YA') return;
    const tgl = ccTglIso_(r.JANJIBAYAR); if (!tgl || tgl > hari) return;
    if (n >= CC.MAX_KIRIM || Date.now() - mulai > CC.MAKS_DETIK * 1000) return;
    const phone = String(r.PHONE), cid = tmCidDigit_(r.CID);
    const teks = 'Selamat ' + ccSalam_() + ' Bapak/Ibu ' + (r.NAMA || '') + ', sesuai kesepakatan, hari ini jadwal pembayaran layanan internet ION Network. Apakah sudah bisa dibayarkan? Kalau belum, boleh kabari kapan kira-kira bisa ya 🙏';
    const k = waKirim_(phone, teks, 'CHAT_CLIENT'); if (!k.ok) { Logger.log('tagih janji gagal ' + cid + ': ' + k.msg); return; }
    tmUpdateRows_(CC.SH.CHAT, x => String(x.PHONE) === phone && tmCidDigit_(x.CID) === cid, { STATUS: 'KESULITAN_BAYAR', JANJIBAYAR: '', PESANTERAKHIR: teks.slice(0, 120) });   // balasannya (sudah bayar / tanggal baru) ditangani AI
    tmLogChat_(phone, cid, 'OUT', teks); ccTahanBot_(phone); n++; CB_PAUSE();
  });
  return n;
}


/* ---------- Halaman dashboard: Lanjut (khusus superadmin) & Perlu Kunjungan (semua admin) ---------- */
// jenis 'menunggu' = Baris 3 yang sudah ada foto bukti (siap dilaporkan superadmin); 'sudah' = client lanjut yang sudah dilaporkan (laporannya juga tertulis di sheet LANJUT BERLANGGANAN oleh gmProses_)
function ccDaftarLanjut_(d, au) {
  if (!au || au.role !== 'ADMIN') return tmErr_('Halaman ini hanya untuk superadmin.');
  const chat = {}; tmRead_(CC.SH.CHAT).forEach(r => { const c = tmCidDigit_(r.CID); if (c) chat[c] = r; });
  const waktu = v => v instanceof Date ? tmWaktuTxt_(v) : String(v || '');
  let data;
  if (d.jenis === 'sudah') {
    data = Object.keys(chat).map(c => chat[c]).filter(r => String(r.STATUS) === 'LANJUT_DILAPOR')
      .sort((a, b) => ((b.WAKTUBALAS instanceof Date ? b.WAKTUBALAS.getTime() : 0) - (a.WAKTUBALAS instanceof Date ? a.WAKTUBALAS.getTime() : 0)))
      .map(r => ({ phone: String(r.PHONE || ''), cid: tmCidDigit_(r.CID), nama: String(r.NAMA || ''), odp: String(r.ODP || ''), pop: String(r.POP || ''), bukti: String(r.FOTOBUKTI || ''), waktu: waktu(r.WAKTUBALAS) }));
  } else {
    let b3 = []; try { b3 = tmRead_(TM.SH.B3); } catch (e) { b3 = []; }
    data = b3.filter(r => r.FOTOBUKTI && tmCidDigit_(r.CID)).map(r => { const c = tmCidDigit_(r.CID), ch = chat[c] || {}; return { phone: String(r.PHONE || ch.PHONE || ''), cid: c, nama: String(r.NAMA || ch.NAMA || ''), odp: String(r.ODP || ch.ODP || ''), pop: String(r.POP || ch.POP || ''), bukti: String(r.FOTOBUKTI), waktu: waktu(r.WAKTU) }; });
  }
  return { status: 'success', data: data.slice(0, 400) };
}

// client yang BERHENTI lewat chat client dan sudah mengirim foto rumah atau Sherlock, perangkatnya belum diambil -> perlu dikunjungi teknisi
function ccDaftarKunjungan_(au) {
  const diambil = ccCidSet_(TM.SH.DIAMBIL);
  const data = tmRead_(CC.SH.CHAT).filter(r => tmCidDigit_(r.CID) && ['MINTA_FOTO', 'FOTO_DITERIMA', 'BERHENTI', 'SIAP_DIAMBIL'].indexOf(String(r.STATUS)) >= 0
      && (r.FOTORUMAH || r.SHERLOCK) && !diambil[tmCidDigit_(r.CID)])
    .map(r => ({ phone: String(r.PHONE || ''), cid: tmCidDigit_(r.CID), nama: String(r.NAMA || ''), odp: String(r.ODP || ''), pop: String(r.POP || ''), foto: String(r.FOTORUMAH || ''), sherlock: String(r.SHERLOCK || ''),
      status: String(r.STATUS), oleh: String(r.DIKIRIMOLEH || ''), waktu: tmWaktuTxt_(r.WAKTUBALAS) }));
  return { status: 'success', data: data.slice(0, 400) };
}

// reaksi ✅ / 👍 yang SAYA pasang di WhatsApp pada chat client (sherlock, foto, atau chat terakhir) = data client berhenti itu sudah saya ambil
function ccReaksiClient_(phone, emoji, dariSaya) {
  if (!dariSaya) return 'reaksi dari client, diabaikan';
  if (!emoji) return 'reaksi dicabut / kosong, diabaikan';
  if (!/^(\uD83D\uDC4D|\u2705|\u2714|\u2611|\uD83C\uDD97|\uD83D\uDC4C)/.test(String(emoji))) return 'reaksi ' + emoji + ' bukan tanda diambil (yang diterima: \uD83D\uDC4D \u2705 \u2714 \u2611 \uD83C\uDD97 \uD83D\uDC4C), diabaikan';
  const rows = tmRead_(CC.SH.CHAT).filter(r => String(r.PHONE) === phone && tmCidDigit_(r.CID) && ['MINTA_FOTO', 'FOTO_DITERIMA', 'BERHENTI', 'SIAP_DIAMBIL'].indexOf(String(r.STATUS)) >= 0);
  if (!rows.length) return 'reaksi ' + emoji + ': tidak ada client berhenti di chat ini, diabaikan';
  rows.forEach(r => {
    const c = tmCidDigit_(r.CID);
    try { tmHapusCid_(TM.SH.B1, c); } catch (e) { Logger.log('reaksi hapus Baris 1: ' + e.message); }
    ccStatusChatCid_(c, 'BERHENTI_DILAPOR');
    tmLogChat_(phone, c, 'OUT', '[admin memberi reaksi ' + emoji + ': sudah diambil, dihapus dari Baris 1]');
  });
  return 'reaksi ' + emoji + ': ' + rows.length + ' client ditandai sudah diambil';
}
