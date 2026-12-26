import { Chess } from './vendor/chess.js';
import { DERSLER } from './dersler.js';

const $ = id => document.getElementById(id);
const DERINLIK = 14;
const VAL = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 100 };
const AD = { p: 'piyon', n: 'at', b: 'fil', r: 'kale', q: 'vezir', k: 'şah' };
const ETIKET = {
  parlak: ['!!', 'Parlak', '#1baca6'], harika: ['!', 'Harika', '#5c8bb0'],
  eniyi: ['★', 'En iyi', '#81b64c'], cokiyi: ['✓', 'Çok iyi', '#6a9a45'],
  iyi: ['✓', 'İyi', '#77916a'], kitap: ['📖', 'Kitap', '#a88865'],
  yanlis: ['?!', 'Yanlışlık', '#d9a92f'], hata: ['?', 'Hata', '#e6912c'],
  kacan: ['✗', 'Kaçırılan fırsat', '#ee6b55'], buyuk: ['??', 'Büyük hata', '#ca3431'],
};
const tr = san => san.replace(/[KQRBN]/g, c => ({ K: 'Ş', Q: 'V', R: 'K', B: 'F', N: 'A' })[c]);

let oyun = [];          // {fen, move} listesi: oynanan hamleler
let basFen = new Chess().fen();
let i = 0;              // gösterilen hamle sayısı
let sonuc = [];         // hamle değerlendirmeleri
let ana = null;         // varyant denenirken saklanan asıl maç
let macVar = false, ok = null;
let ders = null, macSonuc = [];  // açık ders ve asıl maçın değerlendirmeleri
const S = k => sonuc[k] ?? (ana && k < ana.i ? ana.sonuc[k] : undefined);
let cevrik = false, secili = null, pieces = {}, openings = {}, surum = 0;

// ---------- Motor ----------
const motor = new Worker('engine/stockfish-19-lite-single.js');
let dinle = null;
motor.onmessage = e => dinle && dinle(String(e.data));
const hazir = new Promise(res => {
  dinle = s => { if (s === 'readyok') res(); };
  motor.postMessage('uci');
  motor.postMessage('setoption name MultiPV value 2');
  motor.postMessage('isready');
});

const onbellek = new Map();
let kuyruk = hazir;
function incele(fen) {
  if (!onbellek.has(fen)) {
    const is = kuyruk.then(() => ara(fen));
    kuyruk = is;
    onbellek.set(fen, is);
  }
  return onbellek.get(fen);
}
function ara(fen) {
  const c = new Chess(fen);
  if (c.isGameOver()) return Promise.resolve({ lines: [], skor: c.isCheckmate() ? { mate: 0 } : { cp: 0 } });
  return new Promise(res => {
    const lines = [];
    let sig = null;       // düşük derinlikteki ilk tercih
    dinle = s => {
      const m = s.match(/^info .*?depth (\d+) .*?multipv (\d+) score (cp|mate) (-?\d+).*? pv (.+)$/);
      if (m && !/bound/.test(s)) {
        lines[m[2] - 1] = { [m[3]]: +m[4], pv: m[5].split(' ') };
        if (+m[1] <= 5 && m[2] === '1') sig = lines[0].pv[0];
      }
      if (s.startsWith('bestmove')) res({ lines, skor: lines[0], sig });
    };
    motor.postMessage('position fen ' + fen);
    motor.postMessage('go depth ' + DERINLIK);
  });
}

// Hamle sırasındaki tarafın kazanma olasılığı (0–100)
const olasilik = s => s.mate !== undefined
  ? (s.mate > 0 ? 100 : 0)
  : 100 / (1 + Math.exp(-0.00368208 * s.cp));

// ---------- Satranç yardımcıları ----------
const uci = m => m.from + m.to + (m.promotion || '');
const oyna = (c, u) => c.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });

// Bir karede taş alışverişinden sırası gelen tarafın net kazancı
function takas(c, kare) {
  const al = c.moves({ verbose: true }).filter(m => m.to === kare && m.captured)
    .sort((a, b) => VAL[a.piece] - VAL[b.piece])[0];
  if (!al) return 0;
  c.move(al);
  const net = VAL[al.captured] - takas(c, kare);
  c.undo();
  return Math.max(0, net);
}
function catal(c, kare) {
  const tas = c.get(kare);
  const parca = c.fen().split(' ');
  parca[1] = tas.color; parca[3] = '-';
  let d;
  try { d = new Chess(parca.join(' '), { skipValidation: true }); } catch { return null; }
  const hedef = d.moves({ square: kare, verbose: true })
    .filter(m => m.captured && (m.captured === 'k' || VAL[m.captured] > VAL[tas.type]));
  const tekil = [...new Map(hedef.map(m => [m.to, AD[m.captured]])).values()];
  return tekil.length > 1 ? tekil.join(' ve ') : null;
}
function varyant(fen, pv, n = 5) {
  const c = new Chess(fen), out = [];
  for (const u of pv.slice(0, n)) {
    const no = c.moveNumber(), beyaz = c.turn() === 'w';
    const m = oyna(c, u);
    out.push((beyaz ? no + '. ' : out.length ? '' : no + '… ') + tr(m.san));
  }
  return out.join(' ');
}

// ---------- Değerlendirme ----------
async function degerlendir(fen, hamle, onceki) {
  const c = new Chess(fen);
  const m = c.move(hamle);
  const once = await incele(fen);
  const sonra = await incele(c.fen());
  const enIyi = once.lines[0];
  const p0 = olasilik(enIyi);
  const ayni = uci(m) === enIyi.pv[0];
  const p1 = c.isCheckmate() ? 100 : c.isGameOver() ? 50 : 100 - olasilik(sonra.skor);
  const kayip = ayni ? 0 : Math.max(0, p0 - p1);
  const p2 = once.lines[1] ? olasilik(once.lines[1]) : null;

  const feda = takas(c, m.to) - (m.captured ? VAL[m.captured] : 0) >= 2;
  const zor = once.sig && once.sig !== enIyi.pv[0] && !m.captured;
  const tek = p2 !== null && p0 - p2 >= 15;

  let tur;
  if (kayip < 2 && !c.isCheckmate() && p1 >= 40 && (p2 === null || p2 < 97) && (feda || (ayni && zor && tek))) tur = 'parlak';
  else if (ayni && tek && !(m.captured && onceki?.move.captured && onceki.move.to === m.to)) tur = 'harika';
  else if (ayni) tur = 'eniyi';
  else if (kayip < 2) tur = 'cokiyi';
  else if (kayip < 5) tur = 'iyi';
  else if (kayip < 10) tur = 'yanlis';
  else if ((onceki && ['hata', 'buyuk', 'kacan'].includes(onceki.tur) && p1 >= 35)
    || (enIyi.mate > 0 && p1 >= 50)) tur = 'kacan';
  else tur = kayip < 20 ? 'hata' : 'buyuk';

  const ac = openings[c.fen().split(' ').slice(0, 3).join(' ')];
  if (ac && kayip < 10) tur = 'kitap';

  return { tur, move: m, fen, sonraFen: c.fen(), once, sonra, kayip, feda, ac, metin: anlat() };

  function anlat() {
    const s = [];
    const bc = new Chess(fen);
    const bm = oyna(bc, enIyi.pv[0]);
    const cevap = sonra.lines[0];

    if (c.isCheckmate()) return ['Mat! Harika bir bitiriş.'];
    if (tur === 'parlak') s.push(feda
      ? `Bu bir taş fedası: ${AD[m.piece]} alınabilir ama motor bunun doğru olduğunu söylüyor.`
      : 'Görmesi zor bir hamle: ilk bakışta akla gelmiyor ama en güçlüsü bu.');
    if (tur === 'harika') s.push('Bu konumdaki açık ara en güçlü hamleyi buldun.');
    if (catal(c, m.to) && kayip < 5) s.push(`Çatal: aynı anda ${catal(c, m.to)} tehdit ediliyor.`);

    if (kayip >= 5) {
      if (enIyi.mate > 0) s.push(`${enIyi.mate} hamlede mat vardı ve kaçtı.`);
      if (sonra.skor.mate > 0) s.push(`Bu hamle rakibe ${sonra.skor.mate} hamlede mat imkânı veriyor.`);
      else if (cevap) {
        const rc = new Chess(c.fen());
        const r = oyna(rc, cevap.pv[0]);
        if (r.captured && takas(new Chess(c.fen()), r.to) >= 2)
          s.push(`${AD[r.captured][0].toUpperCase() + AD[r.captured].slice(1)} korumasız kalıyor: rakip ${tr(r.san)} ile kazanç sağlar.`);
        else if (catal(rc, r.to)) s.push(`Rakip ${tr(r.san)} ile çatal atabilir (${catal(rc, r.to)}).`);
        else s.push(`Rakibin güçlü cevabı: ${tr(r.san)}.`);
      }
      let neden = '';
      if (catal(bc, bm.to)) neden = ` (${catal(bc, bm.to)} çatalı)`;
      else if (bm.captured) neden = ` (${AD[bm.captured]} alıyor)`;
      else if (bm.san.includes('+')) neden = ' (şah çekiyor)';
      s.push(`Daha iyisi ${tr(bm.san)}${neden}: ${varyant(fen, enIyi.pv)}`);
    }

    // Açılış ilkeleri
    const no = +fen.split(' ')[5];
    if (no <= 10 && kayip >= 2) {
      if (m.piece === 'q') s.push('Açılışta veziri erken çıkarmak riskli; önce atları ve filleri geliştir.');
      else if (m.piece === 'p' && 'ah'.includes(m.from[0])) s.push('Açılışta kenar piyonu yerine merkeze ve taş gelişimine öncelik ver.');
      else if (['n', 'b'].includes(m.piece) && !'18'.includes(m.from[1]) && !m.captured) s.push('Aynı taşı tekrar oynamak yerine yeni bir taş geliştirmeyi düşün.');
    }
    if (m.san.startsWith('O-O') && kayip < 5) s.push('Rok ile şahın güvende, kalen oyuna giriyor.');
    if (!s.length) s.push(kayip < 2 ? 'Sağlam bir hamle.' : `Oynanabilir. Motorun tercihi ${tr(bm.san)}.`);
    return s;
  }
}

// ---------- Ekran ----------
const simdikiFen = () => i ? S(i - 1)?.sonraFen ?? oyun[i - 1].after : basFen;

function ciz() {
  const okHamle = ok;
  const c = new Chess(simdikiFen());
  const son = i ? oyun[i - 1] : null;
  const hedef = secili ? c.moves({ square: secili, verbose: true }).map(m => m.to) : [];
  const t = $('tahta');
  t.innerHTML = '';
  for (let r = 0; r < 8; r++) for (let f = 0; f < 8; f++) {
    const x = cevrik ? 7 - f : f, y = cevrik ? r + 1 : 8 - r;
    const kare = 'abcdefgh'[x] + y;
    const d = document.createElement('div');
    d.className = 'kare' + ((x + y) % 2 ? ' koyu' : '');
    if (son && (kare === son.from || kare === son.to)) d.classList.add('son');
    if (kare === secili) d.classList.add('secili');
    if (hedef.includes(kare)) d.classList.add('hedef');
    d.dataset.kare = kare;
    const p = c.get(kare);
    if (p) {
      const img = document.createElement('img');
      const k = p.color === 'w' ? p.type.toUpperCase() : p.type;
      img.src = 'data:image/svg+xml,' + encodeURIComponent(pieces[k]);
      img.alt = AD[p.type];
      d.append(img);
    }
    if (i && S(i - 1) && kare === son.to) {
      const [isaret, , renk] = ETIKET[S(i - 1).tur];
      d.insertAdjacentHTML('beforeend', `<span class="rozet" style="background:${renk}">${isaret}</span>`);
    }
    d.onclick = () => dokun(kare);
    t.append(d);
  }
  const xy = k => {
    let x = k.charCodeAt(0) - 97, y = 8 - k[1];
    if (cevrik) { x = 7 - x; y = 7 - y; }
    return [x + .5, y + .5];
  };
  let svg = '';
  if (okHamle) {
    const [a, b] = xy(okHamle.from), [e, f] = xy(okHamle.to);
    svg = `<defs><marker id="uc" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="2.6" markerHeight="2.6" orient="auto"><path d="M0 0L10 5L0 10z" fill="#ff9800"/></marker></defs>
      <line x1="${a}" y1="${b}" x2="${e}" y2="${f}" stroke="#ff9800" stroke-width=".18" opacity=".85" marker-end="url(#uc)"/>`;
  }
  $('ok').innerHTML = svg;
}

async function cubuk() {
  const n = ++surum, fen = simdikiFen();
  const r = await incele(fen);
  if (n !== surum) return;
  const c = new Chess(fen);
  let p = olasilik(r.skor);
  if (c.turn() === 'b') p = 100 - p;
  $('dolu').style.height = p + '%';
}

// Doğruluk yüzdesi (Lichess formülüne benzer, yaklaşık)
function dogruluk() {
  const yuzde = renk => {
    const x = macSonuc.filter(s => s && s.move.color === renk)
      .map(s => Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * s.kayip) - 3.1669)));
    return x.length ? '%' + (x.reduce((a, b) => a + b, 0) / x.length).toFixed(1) : '–';
  };
  $('dogruluk').hidden = !!ders || !macSonuc.length;
  $('dogruluk').innerHTML = `<div>Beyaz <b>${yuzde('w')}</b></div><div>Siyah <b>${yuzde('b')}</b></div>`;
}

function goster() {
  dogruluk();
  secili = null;
  ok = null;
  ciz();
  const s = i ? S(i - 1) : null;
  const c = new Chess(simdikiFen());
  let ad = 'Başlangıç konumu';
  for (let k = 0; k < i; k++) ad = openings[oyun[k].after.split(' ').slice(0, 3).join(' ')] || ad;
  $('acilis').textContent = '📖 ' + ad;
  const koc = $('koc');
  if (s) {
    const [isaret, isim, renk] = ETIKET[s.tur];
    const no = s.fen.split(' ')[5] + (s.move.color === 'w' ? '.' : '…');
    koc.innerHTML = `<p><b style="color:${renk}">${no} ${tr(s.move.san)} ${isaret} ${isim}</b></p>` + s.metin.map(x => `<p>${x}</p>`).join('');
  } else if (i) koc.innerHTML = '<p>İnceliyorum…</p>';
  else koc.innerHTML = '<p>Bir maç yükle ya da tahtada hamle yaparak açılış çalış. 💡 ile en iyi hamleyi sorabilirsin.</p>';
  if (c.isGameOver()) koc.insertAdjacentHTML('beforeend', '<p>Oyun bitti.</p>');
  if (ders) dersMetni();
  $('tekrar').hidden = !i || !!ders;
  $('don').hidden = !ana;
  if (ana) koc.insertAdjacentHTML('afterbegin', '<p>🔀 <i>Varyant deniyorsun. “Maça dön” ile asıl maça dönersin.</i></p>');
  document.querySelectorAll('#liste button').forEach((b, k) => b.classList.toggle('aktif', k === i - 1));
  cubuk();
  oner();
}

// Seçenek açıksa her konumda en iyi hamleyi okla göster
async function oner() {
  if (!$('eniyi').checked || ders?.alistirma) return;
  const fen = simdikiFen();
  const r = await incele(fen);
  if (!$('eniyi').checked || fen !== simdikiFen() || !r.lines[0]) return;
  ok = oyna(new Chess(fen), r.lines[0].pv[0]);
  ciz();
  $('oneri')?.remove();
  $('koc').insertAdjacentHTML('beforeend', `<p id="oneri">💡 Şimdi en iyi hamle: <b>${tr(ok.san)}</b><br><small>${varyant(fen, r.lines[0].pv)}</small></p>`);
}

function listele() {
  $('liste').innerHTML = '';
  oyun.forEach((m, k) => {
    const li = document.createElement('li'), b = document.createElement('button');
    const s = S(k);
    b.textContent = `${Math.floor(k / 2) + +basFen.split(' ')[5]}${m.color === 'w' ? '.' : '…'} ${tr(m.san)} ${s ? ETIKET[s.tur][0] : ''}`;
    if (s) b.style.borderLeft = `5px solid ${ETIKET[s.tur][2]}`;
    b.onclick = () => { i = k + 1; goster(); };
    li.append(b);
    $('liste').append(li);
  });
}

function ozetle(dizi = sonuc) {
  const say = (t, renk) => dizi.filter(s => s.tur === t && s.move.color === renk).length;
  $('ozet').innerHTML = '<table><tr><th></th><th>Beyaz</th><th>Siyah</th></tr>' +
    Object.entries(ETIKET).map(([k, [is, ad, renk]]) =>
      `<tr><td><b style="color:${renk}">${is}</b> ${ad}</td><td>${say(k, 'w')}</td><td>${say(k, 'b')}</td></tr>`).join('') + '</table>';
}

let oturum = 0;
function macaDon() {
  if (!ana) return;
  ({ oyun, sonuc, i } = ana);
  ana = null;
  listele(); goster();
}

async function dokun(kare) {
  const c = new Chess(simdikiFen());
  const p = c.get(kare);
  if (p && p.color === c.turn()) { secili = kare; return ciz(); }
  if (!secili) return;
  if (ders) {
    const kimden = secili, hedef = ders.hamleler[i];
    secili = null;
    if (!ders.alistirma || !hedef || i !== oyun.length || hedef.color !== ders.renk) return ciz();
    if (!c.moves({ square: kimden, verbose: true }).some(x => x.to === kare)) return ciz();
    if (hedef.from === kimden && hedef.to === kare) { ilerle(); return rakip(); }
    ders.yanlis++;
    if (ders.yanlis >= 2) ok = hedef;
    ciz();
    $('koc').insertAdjacentHTML('beforeend', ders.yanlis >= 2 ? '<p>👉 Okla gösterdim, dene.</p>' : `<p>❌ Bu dersteki hamle değil. İpucu: ${AD[hedef.piece]} oyna.</p>`);
    return;
  }
  const m = c.moves({ square: secili, verbose: true }).find(x => x.to === kare && (!x.promotion || x.promotion === 'q'));
  if (!m) { secili = null; return ciz(); }
  // Sıradaki hamlenin aynısıysa sadece ilerle
  if (oyun[i] && uci(oyun[i]) === uci(m)) { i++; return goster(); }
  // Farklı hamle: asıl maçı sakla, varyantı ayrı bir kopyada sürdür
  if (macVar && !ana) {
    ana = { oyun, sonuc, i };
    oyun = oyun.slice(0, i); sonuc = sonuc.slice(0, i);
  } else if (i < oyun.length) {
    if (ana) ana.i = Math.min(ana.i, i);
    oyun = oyun.slice(0, i); sonuc = sonuc.slice(0, i);
  }
  oyun.push(m); i++;
  listele(); goster();
  const k = i - 1, dizi = sonuc;
  const s = await degerlendir(m.before, m.san, S(k - 1));
  if (dizi !== sonuc || oyun[k] !== m) return;
  sonuc[k] = s;
  listele(); goster();
}

// ---------- Açılış dersleri ----------
let saklanan = null;
const bitenler = () => { try { return JSON.parse(localStorage.getItem('dersler')) || []; } catch { return []; } };

function dersListesi() {
  const b = bitenler();
  $('derslist').innerHTML = '';
  for (const d of DERSLER) {
    const kutu = document.createElement('div');
    kutu.innerHTML = `<b>${b.includes(d.id) ? '✅ ' : ''}${d.ad}</b><p>${d.fikir}</p><button>📖 Öğren</button><button>🎯 Sıra sende</button>`;
    const [ogren, dene] = kutu.querySelectorAll('button');
    ogren.onclick = () => dersAc(d, false);
    dene.onclick = () => dersAc(d, true);
    $('derslist').append(kutu);
  }
}
function dersAc(d, alistirma) {
  if (!ders) saklanan = { oyun, sonuc, i, basFen, ana, macVar, cevrik };
  const g = new Chess();
  const hamleler = d.hamle.map(([san]) => g.move(san));
  ders = { ...d, alistirma, hamleler, yanlis: 0, no: (ders?.no || 0) + 1 };
  oyun = alistirma ? [] : hamleler; sonuc = []; i = 0; ana = null; macVar = false;
  basFen = new Chess().fen(); cevrik = d.renk === 'b';
  $('ozet').innerHTML = '';
  listele(); goster();
  $('dersler').open = false;
  if (alistirma && d.renk === 'b') rakip();
  scrollTo(0, 0);
}
function dersKapat() {
  if (!ders) return;
  ders = null;
  ({ oyun, sonuc, i, basFen, ana, macVar, cevrik } = saklanan);
  listele(); goster(); dersListesi();
  if (macSonuc.length) ozetle(macSonuc);
}
function dersMetni() {
  const koc = $('koc');
  let h = `<p><b>📚 ${ders.ad}</b></p>`;
  if (i) h += `<p><b>${tr(ders.hamle[i - 1][0])}</b>: ${ders.hamle[i - 1][1]}</p>`;
  else h += `<p>${ders.fikir}</p>`;
  if (i === ders.hamle.length) h += '<p>🎉 Ders tamam!</p>';
  else h += ders.alistirma ? '<p>🎯 Sıra sende: dersteki hamleyi tahtada oyna.</p>' : '<p>▶ ile sonraki hamleye geç.</p>';
  h += '<button id="kapat">Dersi bitir</button>';
  koc.innerHTML = h;
  $('kapat').onclick = dersKapat;
}
function ilerle() {
  oyun.push(ders.hamleler[i]); i++; ders.yanlis = 0;
  listele(); goster();
  if (i === ders.hamle.length) {
    try { localStorage.setItem('dersler', JSON.stringify([...new Set([...bitenler(), ders.id])])); } catch {}
    dersListesi();
  }
}
function rakip() {
  const no = ders.no;
  setTimeout(() => {
    if (ders?.no === no && i < ders.hamle.length && i === oyun.length && ders.hamleler[i].color !== ders.renk) ilerle();
  }, 700);
}
$('analiz').onclick = async () => {
  if (ders) dersKapat();
  const g = new Chess();
  try { g.loadPgn($('pgn').value.trim()); }
  catch { $('durum').textContent = 'PGN okunamadı. Metnin tamamını yapıştırdığından emin ol.'; return; }
  const h = g.history({ verbose: true });
  if (!h.length) { $('durum').textContent = 'PGN içinde hamle bulunamadı.'; return; }
  const no = ++oturum;
  $('analiz').disabled = true;
  const mac = [];
  macSonuc = mac;
  oyun = h; basFen = h[0].before; sonuc = mac; i = 0; ana = null; macVar = true;
  $('ozet').innerHTML = '';
  listele(); goster();
  for (let k = 0; k < h.length; k++) {
    $('durum').textContent = `Analiz ediliyor: ${k + 1} / ${h.length}`;
    const s = await degerlendir(h[k].before, h[k].san, mac[k - 1]);
    if (no !== oturum) return;
    mac[k] = s;
    dogruluk();
    // Kullanıcı varyanttaysa analiz arka planda sürer
    if (sonuc === mac || (ana && k < ana.i)) { listele(); if (i === k + 1) goster(); }
  }
  $('durum').textContent = 'Analiz tamam. Hamlelere dokunarak incele.';
  $('analiz').disabled = false;
  $('yukle').open = false;
  if (!ders) ozetle(mac);
  if (sonuc === mac && !i) { i = 1; goster(); }
};

$('eniyi').onchange = () => {
  try { localStorage.setItem('eniyi', $('eniyi').checked ? '1' : ''); } catch {}
  goster();
};
try { $('eniyi').checked = !!localStorage.getItem('eniyi'); } catch {}
$('don').onclick = macaDon;
$('tekrar').onclick = () => {
  i--; goster();
  $('koc').innerHTML = '<p>Sıra sende: daha iyi bir hamle bul! Taşa, sonra gideceği kareye dokun.</p>';
};
$('ilk').onclick = () => { macaDon(); i = 0; goster(); };
$('geri').onclick = () => {
  if (ana && i <= ana.i + 1) return macaDon(); // varyantın başından geri: maça dön
  if (i) { i--; goster(); }
};
$('ileri').onclick = () => { if (i < oyun.length) { i++; goster(); } };
$('son').onclick = () => { i = oyun.length; goster(); };
$('cevir').onclick = () => { cevrik = !cevrik; goster(); };

[pieces, openings] = await Promise.all(['pieces.json', 'openings.json'].map(u => fetch(u).then(r => r.json())));
goster();
dersListesi();
await hazir;
$('durum').textContent = 'Koç hazır.';
