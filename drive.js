/* Notas — cópia automática no Google Drive.
   O app não tem servidor. A cópia passa por um pequeno script do Google (Apps Script) que o dono cria na própria conta:
   o app gera o código do script com uma chave secreta, o dono cola em script.google.com e publica como "App da Web".
   Depois disso o app manda as notas para esse endereço sem pedir login de novo.

   O que vai para o Drive, na pasta "Notas (backup automático)":
   - notas/<título> (<id>).md  texto de cada nota (título, pasta, datas e o texto digitado)
   - pdf/<título> (<id>).pdf   cada nota em PDF, com a escrita à mão, os PDFs e as imagens
   - backups/notas-backup-AAAA-MM-DD.notas   backup completo (o mesmo do botão Backup), um por dia;
                                              o script guarda os dos últimos 14 dias e um por semana até 4 meses
   - _indice.json  lista das notas, com os nomes dos arquivos
   Quando: até 2 minutos depois de uma mudança, ao fechar a nota e ao sair do app. Sem internet, espera e envia depois. */
(()=>{
const A=window.NotasApp;
if(!A||(window.claude&&claude.use))return; // dentro do Claude o app já sincroniza pela conta Claude

const CFG='notas-drive',PEND='notas-drive-pend',ST='notas-drive-st',BAKPREF='notas-tab-lastbak';
const ROOT='Notas (backup automático)';
const ld=(k,d)=>{try{return JSON.parse(localStorage.getItem(k)||'null')||d}catch(e){return d}};
const sv=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
let cfg=ld(CFG,{}),pend=ld(PEND,{md:{},pdf:{},del:{}}),st=ld(ST,{pdf:{},missing:{}});
['md','pdf','del'].forEach(k=>{if(!pend[k]||typeof pend[k]!=='object'||Array.isArray(pend[k]))pend[k]={}});
const saveCfg=()=>sv(CFG,cfg),savePend=()=>sv(PEND,pend),saveSt=()=>sv(ST,st);
const on=()=>!!(cfg.on&&cfg.url&&cfg.chave);
const $=s=>document.getElementById(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---------- chave e script ---------- */
function newKey(){const b=new Uint8Array(24);crypto.getRandomValues(b);return btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
if(!cfg.chave){cfg.chave=newKey();saveCfg()}
const URLRE=/^https:\/\/script\.google\.com\/(a\/macros\/[^/]+|macros)\/s\/[\w-]+\/exec$/;

// Código do Apps Script (Code.gs). A chave entra no lugar de __CHAVE__.
const SCRIPT=`// Notas: cópia automática no Google Drive
// Gerado pelo app Notas. A CHAVE abaixo funciona como senha do app: não compartilhe este código.
var CHAVE = '__CHAVE__';
var PASTA = '${ROOT}';

function doGet() {
  return saida_({ ok: true, app: 'notas-drive', v: 1 });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var d = JSON.parse(e.postData.contents);
    if (d.chave !== CHAVE) return saida_({ ok: false, erro: 'chave' });
    lock.waitLock(60000);
    var raiz = pasta_('', PASTA, null);
    if (d.op === 'teste') return saida_({ ok: true, v: 1, pasta: raiz.getUrl() });
    if (d.op === 'texto') return saida_({ ok: true, r: (d.arquivos || []).map(function (a) { return texto_(raiz, a); }) });
    if (d.op === 'inicio') return saida_(inicio_(raiz, d));
    if (d.op === 'parte') return saida_(parte_(raiz, d));
    if (d.op === 'mover') return saida_({ ok: true, r: (d.chaves || []).map(function (c) { return mover_(raiz, c); }) });
    return saida_({ ok: false, erro: 'op' });
  } catch (err) {
    return saida_({ ok: false, erro: String((err && err.message) || err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function saida_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// pastas e arquivos ficam anotados pelo id, então renomear ou mover no Drive não quebra nada
function pasta_(chave, nome, mae) {
  var P = PropertiesService.getScriptProperties(), k = 'p:' + chave, id = P.getProperty(k), f = null;
  if (id) { try { f = DriveApp.getFolderById(id); if (f.isTrashed()) f = null; } catch (x) { f = null; } }
  if (!f) {
    mae = mae || DriveApp.getRootFolder();
    var it = mae.getFoldersByName(nome);
    f = it.hasNext() ? it.next() : mae.createFolder(nome);
    P.setProperty(k, f.getId());
  }
  return f;
}
function sub_(raiz, nome) { return nome ? pasta_(nome, nome, raiz) : raiz; }
function arquivo_(chave) {
  var id = PropertiesService.getScriptProperties().getProperty('f:' + chave);
  if (!id) return null;
  try { var f = DriveApp.getFileById(id); return f.isTrashed() ? null : f; } catch (x) { return null; }
}
function guarda_(chave, id) { PropertiesService.getScriptProperties().setProperty('f:' + chave, id); }

// texto (as notas em .md e o índice): grava por cima do mesmo arquivo
function texto_(raiz, a) {
  var f = arquivo_(a.chave);
  if (f) {
    f.setContent(a.texto);
    if (f.getName() !== a.nome) f.setName(a.nome);
  } else {
    f = sub_(raiz, a.pasta).createFile(a.nome, a.texto, a.tipo || 'text/plain');
    guarda_(a.chave, f.getId());
  }
  return f.getId();
}

// arquivos grandes (PDF, backup): envio em partes pela API do Drive, por cima do mesmo arquivo quando ele já existe
function inicio_(raiz, d) {
  var P = PropertiesService.getScriptProperties(), a = d.arq, f = arquivo_(a.chave);
  var tipo = a.tipo || 'application/octet-stream', url, meta;
  P.getKeys().forEach(function (k) {
    if (k.indexOf('e:') === 0) { try { if (Date.now() - JSON.parse(P.getProperty(k)).at > 864e5) P.deleteProperty(k); } catch (x) { P.deleteProperty(k); } }
  });
  if (f) {
    url = 'https://www.googleapis.com/upload/drive/v3/files/' + f.getId() + '?uploadType=resumable&fields=id';
    meta = { name: a.nome };
  } else {
    url = 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id';
    meta = { name: a.nome, mimeType: tipo, parents: [sub_(raiz, a.pasta).getId()] };
  }
  var r = UrlFetchApp.fetch(url, {
    method: f ? 'patch' : 'post', contentType: 'application/json; charset=UTF-8', payload: JSON.stringify(meta),
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': tipo, 'X-Upload-Content-Length': String(d.tamanho) },
    muteHttpExceptions: true
  });
  if (r.getResponseCode() !== 200) return { ok: false, erro: erroApi_(r) };
  var h = r.getHeaders(), envio = Utilities.getUuid();
  P.setProperty('e:' + envio, JSON.stringify({ url: h.Location || h.location, chave: a.chave, at: Date.now() }));
  return { ok: true, envio: envio };
}
function parte_(raiz, d) {
  var P = PropertiesService.getScriptProperties(), e = JSON.parse(P.getProperty('e:' + d.envio) || 'null');
  if (!e) return { ok: false, erro: 'envio' };
  var r = UrlFetchApp.fetch(e.url, {
    method: 'put', payload: Utilities.base64Decode(d.b64), contentType: 'application/octet-stream',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'Content-Range': 'bytes ' + d.de + '-' + (d.ate - 1) + '/' + d.total },
    muteHttpExceptions: true
  });
  var c = r.getResponseCode();
  if (c === 308) return { ok: true, fim: false };
  if (c !== 200 && c !== 201) return { ok: false, erro: erroApi_(r) };
  var id = JSON.parse(r.getContentText()).id;
  guarda_(e.chave, id);
  P.deleteProperty('e:' + d.envio);
  if (e.chave.indexOf('backup:') === 0) podar_(sub_(raiz, 'backups'));
  return { ok: true, fim: true, id: id };
}
function erroApi_(r) {
  var t = r.getContentText();
  if (/accessNotConfigured|has not been used|is disabled|SERVICE_DISABLED/i.test(t)) return 'drive-api';
  return 'HTTP ' + r.getResponseCode() + ': ' + t.slice(0, 300);
}

// nota excluída para sempre no app: os arquivos dela vão para a pasta "apagadas" (nada é apagado do Drive)
function mover_(raiz, chave) {
  var f = arquivo_(chave);
  if (!f) return false;
  f.moveTo(sub_(raiz, 'apagadas'));
  PropertiesService.getScriptProperties().deleteProperty('f:' + chave);
  return true;
}

// backups: guarda todos os dos últimos 14 dias e o último de cada semana até 120 dias; os outros vão para a lixeira do Drive
function podar_(pasta) {
  var it = pasta.getFiles(), lista = [], dia = 864e5, agora = Date.now(), semana = {};
  while (it.hasNext()) {
    var f = it.next(), m = /^notas-backup-(\\d{4})-(\\d{2})-(\\d{2})\\.notas$/.exec(f.getName());
    if (m) lista.push({ f: f, t: Date.UTC(+m[1], m[2] - 1, +m[3]) });
  }
  var sem = function (t) { return Math.floor((t / dia + 3) / 7); }; // semanas de segunda a domingo
  lista.forEach(function (x) { var w = sem(x.t); if (!semana[w] || semana[w].t < x.t) semana[w] = x; });
  lista.forEach(function (x) {
    var idade = Math.floor((agora - x.t) / dia);
    if (idade > 14 && (semana[sem(x.t)] !== x || idade > 120)) x.f.setTrashed(true);
  });
}
`;
const scriptText=()=>SCRIPT.replace('__CHAVE__',cfg.chave);

/* ---------- conversa com o script ---------- */
async function post(d,url){
  const ac=new AbortController(),t=setTimeout(()=>ac.abort(),120000);
  try{
    const r=await fetch(url||cfg.url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify({...d,chave:cfg.chave}),redirect:'follow',signal:ac.signal});
    let j;try{j=await r.json()}catch(e){throw Object.assign(new Error('resposta'),{code:'resposta'})}
    if(!j||!j.ok)throw Object.assign(new Error(j&&j.erro||'erro'),{code:j&&j.erro||'erro'});
    return j;
  }finally{clearTimeout(t)}
}
const b64=b=>new Promise((res,rej)=>{const r=new FileReader();r.onload=()=>res(String(r.result).split(',')[1]||'');r.onerror=()=>rej(r.error);r.readAsDataURL(b)});
const PART=4*1024*1024; // múltiplo de 256 KB, como a API do Drive pede
async function upload(chave,pasta,nome,tipo,blob){
  if(!blob.size)return null;
  const ini=await post({op:'inicio',arq:{chave,pasta,nome,tipo},tamanho:blob.size});
  for(let de=0;de<blob.size;de+=PART){
    const ate=Math.min(de+PART,blob.size);
    const r=await post({op:'parte',envio:ini.envio,de,ate,total:blob.size,b64:await b64(blob.slice(de,ate))});
    if(r.fim)return r.id;
  }
  throw new Error('envio incompleto');
}

/* ---------- o que vai para o Drive ---------- */
const safe=s=>(s||'').replace(/[^\p{L}\p{N} ._,()-]+/gu,' ').replace(/\s+/g,' ').trim().slice(0,80);
const baseName=n=>(safe(n.title)||'Sem título')+' ('+n.id+')';
const dt=t=>t?new Date(t).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'}):'';
const day=(t=Date.now())=>{const d=new Date(t);return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const inkPages=n=>(n.pages||[]).filter(p=>p.ink&&p.ink.length).length;
const pdfWorth=n=>!n.trashed&&(n.pages||[]).some(p=>p.t!=='blank'||(p.ink&&p.ink.length)||(p.objs&&p.objs.length));

// texto digitado (HTML do editor) em Markdown simples
function html2md(h){
  if(!h)return '';
  const body=new DOMParser().parseFromString('<!doctype html><body>'+h+'</body>','text/html').body;
  body.querySelectorAll('br').forEach(b=>b.replaceWith('\n'));
  const out=[],txt=e=>e.textContent.replace(/[ \t ]+/g,' ').replace(/ *\n */g,'\n').trim();
  const walk=el=>{for(const c of el.childNodes){
    if(c.nodeType===3){const t=c.nodeValue.replace(/\s+/g,' ').trim();if(t)out.push(t);continue}
    if(c.nodeType!==1)continue;const tag=c.nodeName;
    if(/^H[1-6]$/.test(tag)){const t=txt(c);if(t)out.push('','## '+t,'');continue}
    if(tag==='UL'||tag==='OL'){const todo=c.classList.contains('todo');let i=0;
      for(const li of c.children){if(li.nodeName!=='LI')continue;i++;
        out.push((tag==='OL'?i+'. ':'- ')+(todo?(li.classList.contains('done')?'[x] ':'[ ] '):'')+txt(li).replace(/\n/g,' '))}
      out.push('');continue}
    if(c.querySelector('h1,h2,h3,h4,ul,ol,div,p,blockquote')){walk(c);continue}
    const t=txt(c);if(t)out.push(tag==='BLOCKQUOTE'?'> '+t.replace(/\n/g,'\n> '):t)}};
  walk(body);
  return out.join('\n').replace(/\n{3,}/g,'\n\n').trim();
}
function mdText(n){
  const srcs=Object.values(n.srcs||{}).map(s=>s&&s.name).filter(Boolean);
  const L=['# '+(n.title||'Sem título'),''];
  if(n.trashed)L.push('- Na lixeira do app');
  if(n.folder)L.push('- Pasta: '+n.folder);
  L.push('- Criada: '+dt(n.created),'- Editada: '+dt(n.updated));
  const np=(n.pages||[]).length;
  if(np){const ip=inkPages(n);L.push('- Folhas: '+np+(ip?' ('+ip+' com escrita à mão)':''));
    if(pdfWorth(n))L.push('- Versão com a escrita à mão: pdf/'+baseName(n)+'.pdf')}
  if(srcs.length)L.push('- Arquivos: '+srcs.join(', '));
  const body=html2md(n.html)||(n.txt||'');
  if(body)L.push('','---','',body);
  return L.join('\n')+'\n';
}
function indexText(){
  const notes=Object.values(A.notes()).sort((a,b)=>(b.updated||0)-(a.updated||0));
  return JSON.stringify({app:'notas-tab',atualizado:new Date().toISOString(),
    leiaMe:'Cada nota tem um .md em notas/ (texto) e, quando tem escrita à mão, PDF ou imagem, um .pdf em pdf/. O backup completo, que o app importa de volta, fica em backups/.',
    notas:notes.map(n=>({id:n.id,titulo:n.title||'',pasta:n.folder||'',criada:n.created?new Date(n.created).toISOString():null,editada:n.updated?new Date(n.updated).toISOString():null,
      lixeira:!!n.trashed,folhas:(n.pages||[]).length,folhasComEscrita:inkPages(n),texto:'notas/'+baseName(n)+'.md',
      pdf:st.pdf[n.id]&&pdfWorth(n)?'pdf/'+baseName(n)+'.pdf':null,arquivos:Object.values(n.srcs||{}).map(s=>s&&s.name).filter(Boolean)}))},null,1);
}

/* ---------- envio ---------- */
let busy=false,timer=null,timerAt=0;
function soon(ms){if(!on())return;const at=Date.now()+ms;if(timer&&timerAt<=at)return;clearTimeout(timer);timerAt=at;timer=setTimeout(()=>{timer=null;run()},ms)}
const pendingCount=()=>new Set([...Object.keys(pend.md),...Object.keys(pend.pdf)].filter(id=>A.notes()[id])).size;
function dailyDue(){
  const d=cfg.daily,le=A.lastEdit();
  if(!d)return true;
  if(le<=d.edit)return false;               // nada mudou desde o último
  return d.day!==day()||Date.now()-d.at>6*36e5; // um por dia, atualizado no máximo a cada 6 horas
}
async function run(){
  if(!on()||busy)return;
  if(!navigator.onLine){render();return}
  busy=true;let more=false;
  try{
    await A.flushNow();
    const notes=A.notes();
    // excluídas para sempre
    const del=Object.keys(pend.del);
    if(del.length){await post({op:'mover',chaves:del.flatMap(id=>['md:'+id,'pdf:'+id])});del.forEach(id=>{delete pend.del[id];delete st.pdf[id]});savePend();saveSt()}
    // textos: as notas que mudaram e o índice
    Object.keys(pend.md).forEach(id=>{if(!notes[id])delete pend.md[id]});
    const ids=Object.keys(pend.md);
    for(let i=0;i<ids.length;i+=15){
      const part=ids.slice(i,i+15).map(id=>notes[id]).filter(Boolean),u=part.map(n=>n.updated);
      await post({op:'texto',arquivos:part.map(n=>({chave:'md:'+n.id,pasta:'notas',nome:baseName(n)+'.md',tipo:'text/markdown',texto:mdText(n)}))});
      part.forEach((n,j)=>{if(notes[n.id]===n&&n.updated===u[j])delete pend.md[n.id]});savePend();
    }
    if(ids.length||del.length||!cfg.indexAt)await sendIndex();
    // PDFs: um por vez; a nota aberta só quando o app sai da tela, para não pesar enquanto você escreve
    Object.keys(pend.pdf).forEach(id=>{if(!notes[id]||!pdfWorth(notes[id]))delete pend.pdf[id]});
    const pid=Object.keys(pend.pdf).find(id=>document.hidden||A.curId()!==id);
    if(pid&&!A.exporting()){
      const n=notes[pid],u=n.updated;let bytes=null;
      window.NotasDriveBusy=true;
      try{bytes=await A.buildPdf(n);delete st.missing[pid]}
      catch(e){if(e&&e.message==='missing'){st.missing[pid]=u;delete pend.pdf[pid];savePend();saveSt()}else throw e}
      finally{window.NotasDriveBusy=false}
      if(bytes){
        await upload('pdf:'+pid,'pdf',baseName(n)+'.pdf','application/pdf',new Blob([bytes],{type:'application/pdf'}));
        const first=!st.pdf[pid];st.pdf[pid]=u;saveSt();
        if(notes[pid]===n&&n.updated===u){delete pend.pdf[pid];savePend()}
        if(first)await sendIndex();
      }
    }
    more=Object.keys(pend.pdf).some(id=>document.hidden||A.curId()!==id);
    // backup completo do dia (o mesmo arquivo do botão Backup)
    if(!more&&dailyDue()){
      const edit=A.lastEdit(),d=day(),r=await A.backupBlob();
      await upload('backup:'+d,'backups','notas-backup-'+d+'.notas','application/octet-stream',r.blob);
      cfg.daily={day:d,at:Date.now(),edit};
      sv(BAKPREF,{at:Date.now(),edit,drive:true});try{A.bakDue()}catch(e){}
    }
    cfg.ok=Date.now();cfg.err=null;
  }catch(e){
    cfg.err={at:Date.now(),code:e&&e.code||'',msg:String(e&&e.message||e)};
    if(e&&e.code!=='chave')soon(5*60000);
  }finally{busy=false;saveCfg();render();if(more&&!cfg.err)soon(1500)}
}
async function sendIndex(){
  await post({op:'texto',arquivos:[{chave:'indice',pasta:'',nome:'_indice.json',tipo:'application/json',texto:indexText()}]});
  cfg.indexAt=Date.now();
}

/* ---------- quando enviar ---------- */
addEventListener('notas:mudou',e=>{const id=e.detail;if(!id)return;pend.md[id]=1;pend.pdf[id]=1;savePend();soon(120000)});
addEventListener('notas:apagou',e=>{const id=e.detail;if(!id)return;delete pend.md[id];delete pend.pdf[id];pend.del[id]=1;savePend();soon(5000)});
addEventListener('notas:fechou',()=>soon(3000));
document.addEventListener('visibilitychange',()=>{if(document.hidden)soon(0);else soon(5000)});
addEventListener('online',()=>soon(2000));
addEventListener('offline',()=>render());
setInterval(()=>{if(pendingCount()||Object.keys(pend.del).length||(on()&&dailyDue()))soon(0)},10*60000);
if(on())soon(8000);

/* ---------- tela ---------- */
const BTN='border:1px solid var(--line);border-radius:10px;min-height:40px;padding:0 12px;font-weight:600';
function msgErr(e){
  if(!e)return '';
  if(e.code==='chave')return 'O script no Drive tem outra chave. Toque em Configurar e cole o script de novo.';
  if(e.code==='drive-api')return 'Falta adicionar o serviço Drive API no script (passo 3 de Configurar).';
  if(e.code==='resposta'||e.msg==='Failed to fetch'||/NetworkError|Load failed/.test(e.msg))return 'Não consegui falar com o script. Vou tentar de novo.';
  return 'Erro ao enviar: '+e.msg.slice(0,140);
}
function info(){
  if(!on())return 'Desligada. As notas ficam só neste tablet, a não ser que você salve um backup.';
  const p=pendingCount(),parts=[];
  parts.push(cfg.ok?'Último envio: '+dt(cfg.ok)+'.':'Ainda não enviou nada.');
  if(p)parts.push(p===1?'1 nota esperando para ir.':p+' notas esperando para ir.');
  if(!navigator.onLine)parts.push('Sem internet agora: envia quando a conexão voltar.');
  if(cfg.err&&(!cfg.ok||cfg.err.at>cfg.ok))parts.push(msgErr(cfg.err));
  const miss=Object.keys(st.missing).filter(id=>A.notes()[id]).length;
  if(miss)parts.push(miss===1?'1 nota ficou sem PDF porque um arquivo dela não está neste tablet.':miss+' notas ficaram sem PDF porque arquivos delas não estão neste tablet.');
  return parts.join(' ');
}
function render(){
  const i=$('drvInfo');if(!i)return;
  i.textContent=info();
  $('drvSet').textContent=on()?'Configurar de novo':'Ligar';
  $('drvNow').hidden=!on();$('drvOff').hidden=!on();
  const a=$('drvOpen');const ok=on()&&/^https:\/\/drive\.google\.com\//.test(cfg.pasta||'');a.hidden=!ok;if(ok)a.href=cfg.pasta;
}
function build(){
  const box=$('bInfo');if(!box||$('drvBox'))return;
  const d=document.createElement('div');d.id='drvBox';
  d.style.cssText='border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:0 0 12px;font-size:14px;line-height:1.4';
  d.innerHTML=`<b>Cópia automática no Google Drive</b><p id="drvInfo" style="margin:4px 0 8px;font-size:14px"></p>
  <div style="display:flex;gap:8px;flex-wrap:wrap"><button id="drvSet" style="${BTN}">Ligar</button><button id="drvNow" style="${BTN}" hidden>Enviar agora</button><button id="drvOff" style="${BTN}" hidden>Desligar</button><a id="drvOpen" target="_blank" rel="noopener" style="${BTN};display:inline-grid;place-items:center;color:var(--ink);text-decoration:none" hidden>Abrir no Drive</a></div>`;
  box.after(d);
  const s=document.createElement('div');s.className='dlg';s.id='drv';s.hidden=true;
  s.innerHTML=`<div class="box"><h3>Cópia no Google Drive</h3>
  <p>O app passa a gravar sozinho uma cópia das notas, com a escrita à mão, os PDFs e as imagens, na pasta “${esc(ROOT)}” do seu Drive. Para isso você cria, uma vez, um pequeno script do Google na sua conta. Leva uns 5 minutos.</p>
  <ol style="margin:0 0 12px;padding-left:20px;font-size:15px;line-height:1.45;display:grid;gap:8px">
   <li>Toque em <b>Copiar o script</b>.<div style="margin-top:6px"><button id="drvCopy" style="${BTN}">Copiar o script</button></div></li>
   <li>Abra <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">script.google.com</a> (cria um projeto novo), apague o que estiver no editor e cole.</li>
   <li>Na coluna da esquerda, toque no <b>+</b> ao lado de <b>Serviços</b>, escolha <b>Drive API</b> e toque em <b>Adicionar</b>.</li>
   <li>Toque em <b>Implantar</b> › <b>Nova implantação</b>. Na engrenagem de <b>Selecionar tipo</b>, escolha <b>App da Web</b>. Deixe <b>Executar como: Eu</b> e escolha <b>Quem pode acessar: Qualquer pessoa</b>. Toque em <b>Implantar</b>.</li>
   <li>Toque em <b>Autorizar acesso</b> e escolha a sua conta. O Google avisa que o app não foi verificado, porque o script é seu: toque em <b>Avançado</b>, depois em <b>Acessar</b> o projeto e em <b>Permitir</b>.</li>
   <li>Copie o <b>URL do app da Web</b> (termina em /exec) e cole aqui:</li>
  </ol>
  <input class="tx" id="drvUrl" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" spellcheck="false">
  <p id="drvMsg" style="font-size:14px;margin:-6px 0 12px" hidden></p>
  <p style="font-size:13px">A chave dentro do script funciona como senha deste app: não compartilhe o script. Para trazer as notas de volta noutro aparelho, baixe o arquivo mais recente da pasta backups e use Importar arquivo de backup.</p>
  <textarea id="drvTxt" readonly hidden style="width:100%;min-height:110px;border:1px solid var(--line);border-radius:10px;padding:8px;background:var(--bg);font:12px/1.3 monospace;margin-bottom:12px"></textarea>
  <div class="row"><button id="drvNo">Cancelar</button><button id="drvOk" class="pri" style="padding:0 14px;font-weight:600">Testar e ligar</button></div></div>`;
  document.body.appendChild(s);
  $('drvSet').onclick=()=>{$('drvUrl').value=cfg.url||'';$('drvMsg').hidden=true;$('drvTxt').hidden=true;$('bak').hidden=true;s.hidden=false};
  $('drvNo').onclick=()=>{s.hidden=true};
  $('drvCopy').onclick=async()=>{const t=scriptText();
    try{await navigator.clipboard.writeText(t);A.toast('Script copiado. Agora cole em script.google.com')}
    catch(e){const x=$('drvTxt');x.value=t;x.hidden=false;x.focus();x.select();A.toast('Selecione o texto abaixo e copie')}};
  $('drvOk').onclick=async()=>{
    const u=$('drvUrl').value.trim(),m=$('drvMsg');m.hidden=false;
    if(!URLRE.test(u)){m.textContent='Esse não parece o URL do app da Web. Ele começa com https://script.google.com/ e termina em /exec.';return}
    if(!navigator.onLine){m.textContent='Sem internet agora. Tente de novo com a conexão ligada.';return}
    m.textContent='Testando…';$('drvOk').disabled=true;
    try{
      const r=await post({op:'teste'},u);
      const first=!cfg.on||cfg.url!==u;
      cfg.url=u;cfg.on=true;cfg.err=null;cfg.pasta=r.pasta||cfg.pasta;
      if(first){Object.values(A.notes()).forEach(n=>{pend.md[n.id]=1;if(pdfWorth(n))pend.pdf[n.id]=1});cfg.daily=null;cfg.indexAt=0;savePend()}
      saveCfg();s.hidden=true;A.toast('Cópia no Drive ligada. Enviando as notas…');render();soon(500);
    }catch(e){
      m.textContent=e.code==='chave'?'O script respondeu, mas com outra chave. Copie o script de novo, cole por cima e publique uma nova versão (Implantar › Gerenciar implantações › editar › Nova versão).'
        :e.code==='drive-api'?'Falta o serviço Drive API (passo 3).'
        :'Não consegui falar com o script. Confira o URL e se a implantação está como “Qualquer pessoa”.';
    }finally{$('drvOk').disabled=false}
  };
  $('drvNow').onclick=()=>{if(!navigator.onLine){A.toast('Sem internet agora');return}A.toast('Enviando para o Drive…');soon(0)};
  $('drvOff').onclick=async()=>{if(await A.ask('Desligar a cópia no Drive?','O que já está no Drive continua lá. As notas novas ficam só neste tablet.',false,'Desligar',true)){cfg.on=false;saveCfg();render()}};
  // o diálogo de backup mostra a situação do Drive sempre que abre
  new MutationObserver(()=>{if(!$('bak').hidden)render()}).observe($('bak'),{attributes:true,attributeFilter:['hidden']});
  render();
}
build();

// aviso se faz tempo que não consegue enviar
if(on()&&cfg.err&&cfg.ok&&Date.now()-cfg.ok>2*864e5&&ld('notas-drive-warn',0)!==day()){
  sv('notas-drive-warn',day());setTimeout(()=>A.toast('Faz alguns dias que não consigo gravar no Drive. Veja em Backup.'),4000)}

// para testes
window.NotasDrive={run,soon,html2md,mdText,indexText,scriptText,pend:()=>pend,cfg:()=>cfg,st:()=>st,dailyDue,baseName};
})();
