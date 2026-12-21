/* Notas no app Android: roda antes da página do Notas, só em https://airtonfa.github.io.
   - Google Drive: o login vai pelo Android (o Google não aceita login dentro de um app que mostra páginas).
   - Tela cheia: o app já é tela cheia; a página não precisa pedir.
   - Arquivos: "Compartilhar" e "Baixar" passam pelo Android (backup, PDF anotado). */
(() => {
  if (window.__notasAndroid) return;
  window.__notasAndroid = true;
  const P = window.NotasAndroid;
  if (!P || !P.postMessage) return;

  const send = o => P.postMessage(JSON.stringify(o));
  const waits = {};
  let seq = 0;
  P.onmessage = e => {
    let m;
    try { m = JSON.parse(e.data); } catch (_) { return; }
    if (m && m.t === 'done' && waits[m.id]) { const w = waits[m.id]; delete waits[m.id]; w(m); }
  };

  // Login do Google: o drive.js chama NOTAS_GOOGLE.go(endereço) em vez de ir até a página do Google.
  window.NOTAS_GOOGLE = Object.assign({}, window.NOTAS_GOOGLE || {}, {
    redirect: true,
    go: u => send({ t: 'auth', url: String(u) })
  });

  // O app já abre em tela cheia: responde como o app instalado em tela cheia.
  const mm = window.matchMedia.bind(window);
  window.matchMedia = q => {
    const s = String(q);
    const m = /display-mode\s*:\s*([a-z-]+)/i.exec(s);
    if (!m) return mm(q);
    return {
      matches: m[1].toLowerCase() === 'fullscreen', media: s, onchange: null,
      addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
      dispatchEvent() { return false; }
    };
  };
  const pronto = function () { return Promise.resolve(); };
  Element.prototype.requestFullscreen = pronto;
  Element.prototype.webkitRequestFullscreen = pronto;

  // Arquivo para o Android, em pedaços
  async function toAndroid(blob, name, mode) {
    const id = ++seq;
    const buf = new Uint8Array(await blob.arrayBuffer());
    const done = new Promise(r => { waits[id] = r; });
    const CH = 393216; // múltiplo de 3: cada pedaço vira base64 sem sobras
    let i = 0;
    do {
      const part = buf.subarray(i, i + CH);
      let s = '';
      for (let j = 0; j < part.length; j += 32768) s += String.fromCharCode.apply(null, part.subarray(j, j + 32768));
      send({ t: 'file', id, name: String(name || 'arquivo'), type: blob.type || 'application/octet-stream',
             mode, first: i === 0, last: i + CH >= buf.length, b64: btoa(s) });
      i += CH;
    } while (i < buf.length);
    const r = await done;
    if (!r.ok) throw Object.assign(new Error(r.msg || 'Não foi possível'), { name: r.cancel ? 'AbortError' : 'Error' });
  }

  // Compartilhar (WhatsApp, e-mail, Drive…)
  navigator.canShare = d => !!(d && d.files && d.files.length === 1);
  navigator.share = async d => {
    const f = d && d.files && d.files[0];
    if (!f) throw new TypeError('Nada para compartilhar');
    await toAndroid(f, f.name, 'share');
  };

  // Baixar: link com download para um blob: ou data: vira arquivo na pasta Downloads do tablet
  document.addEventListener('click', e => {
    const a = e.target && e.target.closest && e.target.closest('a[download]');
    if (!a) return;
    const h = a.href || '';
    if (!h.startsWith('blob:') && !h.startsWith('data:')) return;
    e.preventDefault();
    fetch(h).then(r => r.blob()).then(b => toAndroid(b, a.getAttribute('download') || 'arquivo', 'save')).catch(() => {});
  }, true);
})();
