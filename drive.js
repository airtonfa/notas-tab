/* Notas — cópia automática no Google Drive.
   O app não tem servidor. A cópia passa por um pequeno script do Google (Apps Script) que o dono cria na própria conta:
   o app gera o código do script com uma chave secreta, o dono cola em script.google.com e publica como "App da Web".
   A página do script tem um botão que volta para o app com o endereço dele, então ninguém precisa copiar URL.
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
if(!st.big||typeof st.big!=='object')st.big={};
['md','pdf','del'].forEach(k=>{if(!pend[k]||typeof pend[k]!=='object'||Array.isArray(pend[k]))pend[k]={}});
const saveCfg=()=>sv(CFG,cfg),savePend=()=>sv(PEND,pend),saveSt=()=>sv(ST,st);
const on=()=>!!(cfg.on&&cfg.url&&cfg.chave);
const $=s=>document.getElementById(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* ---------- chave e script ---------- */
function newKey(){const b=new Uint8Array(24);crypto.getRandomValues(b);return btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')}
if(!cfg.chave){cfg.chave=newKey();saveCfg()}
const URLRE=/^https:\/\/script\.google\.com\/(a\/macros\/[^/]+|macros)\/s\/[\w-]+\/exec$/;
const normUrl=u=>String(u||'').trim().replace(/\/u\/\d+\/s\//,'/s/').replace(/[?#].*$/,'');

// Código do Apps Script (Code.gs). A chave entra no lugar de __CHAVE__.
const SCRIPT=`// Notas: cópia automática no Google Drive
// Gerado pelo app Notas. A CHAVE abaixo funciona como senha do app: não compartilhe este código.
var CHAVE = '__CHAVE__';
var PASTA = '${ROOT}';
var APP = '__APP__';

// a página do script: um botão que volta para o app já com o endereço deste script (a chave não aparece aqui)
function doGet() {
  var volta = APP + '#drive=' + encodeURIComponent(ScriptApp.getService().getUrl());
  return HtmlService.createHtmlOutput(
    '<div style="font:18px/1.4 sans-serif;padding:32px 20px;text-align:center">' +
    '<p>O script do Notas está pronto.</p>' +
    '<p><a href="' + volta + '" target="_top" style="display:inline-block;background:#1d2024;color:#fff;' +
    'padding:14px 22px;border-radius:12px;text-decoration:none;font-weight:600">Ligar no Notas</a></p></div>'
  ).setTitle('Notas').addMetaTag('viewport', 'width=device-width, initial-scale=1');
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
    if (d.op === 'arquivo') return saida_(arquivo2_(raiz, d));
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

// PDF e backup até 10 MB: chegam de uma vez; o arquivo novo entra e o anterior vai para a lixeira do Drive
function arquivo2_(raiz, d) {
  var a = d.arq, velho = arquivo_(a.chave);
  var blob = Utilities.newBlob(Utilities.base64Decode(d.b64), a.tipo || 'application/octet-stream', a.nome);
  var f = sub_(raiz, a.pasta).createFile(blob);
  guarda_(a.chave, f.getId());
  if (velho && velho.getId() !== f.getId()) velho.setTrashed(true);
  if (a.chave.indexOf('backup:') === 0) podar_(sub_(raiz, 'backups'));
  return { ok: true, fim: true, id: f.getId() };
}

// arquivos maiores: envio em partes pela API do Drive, por cima do mesmo arquivo quando ele já existe
// (se o Google pedir, é preciso adicionar o serviço "Drive API" no script; o app avisa quando isso acontece)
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
const APPURL=new URL('./',location.href).href.split('#')[0];
const scriptText=()=>SCRIPT.replace('__CHAVE__',cfg.chave).replace('__APP__',APPURL);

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
const SIMPLES=10*1024*1024; // até aqui vai de uma vez, sem precisar do serviço Drive API no script
async function upload(chave,pasta,nome,tipo,blob){
  if(!blob.size)return null;
  if(blob.size<=SIMPLES)return (await post({op:'arquivo',arq:{chave,pasta,nome,tipo},b64:await b64(blob)})).id;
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
      let sent=false;
      if(bytes){
        try{await upload('pdf:'+pid,'pdf',baseName(n)+'.pdf','application/pdf',new Blob([bytes],{type:'application/pdf'}));sent=true;delete st.big[pid]}
        catch(e){if(e&&e.code==='drive-api'){st.big[pid]=u;delete pend.pdf[pid];savePend();saveSt()}else throw e}
      }
      if(sent){
        const first=!st.pdf[pid];st.pdf[pid]=u;saveSt();
        if(notes[pid]===n&&n.updated===u){delete pend.pdf[pid];savePend()}
        if(first)await sendIndex();
      }
    }
    more=Object.keys(pend.pdf).some(id=>document.hidden||A.curId()!==id);
    // backup completo do dia (o mesmo arquivo do botão Backup)
    if(!more&&dailyDue()){
      const edit=A.lastEdit(),d=day(),r=await A.backupBlob();
      try{
        await upload('backup:'+d,'backups','notas-backup-'+d+'.notas','application/octet-stream',r.blob);
        cfg.daily={day:d,at:Date.now(),edit};
        sv(BAKPREF,{at:Date.now(),edit,drive:true});try{A.bakDue()}catch(e){}
      }catch(e){if(e&&e.code==='drive-api')cfg.daily={day:d,at:Date.now(),edit,big:r.blob.size};else throw e}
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
const DRIVEAPI='No script, toque no + ao lado de Serviços, escolha Drive API e Adicionar. Depois toque em Enviar agora.';
function msgErr(e){
  if(!e)return '';
  if(e.code==='chave')return 'O script no Google tem outra chave. Toque em Configurar de novo.';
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
  const big=Object.keys(st.big).filter(id=>A.notes()[id]).length+(cfg.daily&&cfg.daily.big?1:0);
  if(big)parts.push((big===1?'1 arquivo passou de 10 MB e ainda não foi.':big+' arquivos passaram de 10 MB e ainda não foram.')+' '+DRIVEAPI);
  return parts.join(' ');
}
function render(){
  const i=$('drvInfo');if(!i)return;
  i.textContent=info();
  $('drvSet').textContent=on()?'Configurar de novo':'Ligar';
  $('drvNow').hidden=!on();$('drvOff').hidden=!on();
  const a=$('drvOpen');const ok=on()&&/^https:\/\/drive\.google\.com\//.test(cfg.pasta||'');a.hidden=!ok;if(ok)a.href=cfg.pasta;
}
// liga a cópia com o endereço do script (vem do botão "Ligar no Notas" da página do script, ou colado à mão)
async function connect(u){
  u=normUrl(u);
  if(!URLRE.test(u))throw Object.assign(new Error('url'),{code:'url'});
  if(!navigator.onLine)throw Object.assign(new Error('offline'),{code:'offline'});
  const r=await post({op:'teste'},u);
  const first=!cfg.on||cfg.url!==u;
  cfg.url=u;cfg.on=true;cfg.err=null;cfg.pasta=r.pasta||cfg.pasta;
  if(first){Object.values(A.notes()).forEach(n=>{pend.md[n.id]=1;if(pdfWorth(n))pend.pdf[n.id]=1});cfg.daily=null;cfg.indexAt=0;savePend()}
  saveCfg();render();soon(500);
}
const connMsg=e=>e.code==='url'?'Esse não parece o endereço do script. Ele começa com https://script.google.com/ e termina em /exec.'
  :e.code==='offline'?'Sem internet agora. Tente de novo com a conexão ligada.'
  :e.code==='chave'?'Esse script foi copiado de outro aparelho. Toque em Copiar e abrir o Google de novo, cole por cima e crie uma nova implantação.'
  :'Não consegui falar com o script. Confira se a implantação está com acesso para Qualquer pessoa.';
function build(){
  const box=$('bInfo');if(!box||$('drvBox'))return;
  const d=document.createElement('div');d.id='drvBox';
  d.style.cssText='border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:0 0 12px;font-size:14px;line-height:1.4';
  d.innerHTML=`<b>Cópia automática no Google Drive</b><p id="drvInfo" style="margin:4px 0 8px;font-size:14px"></p>
  <div style="display:flex;gap:8px;flex-wrap:wrap"><button id="drvSet" style="${BTN}">Ligar</button><button id="drvNow" style="${BTN}" hidden>Enviar agora</button><button id="drvOff" style="${BTN}" hidden>Desligar</button><a id="drvOpen" target="_blank" rel="noopener" style="${BTN};display:inline-grid;place-items:center;color:var(--ink);text-decoration:none" hidden>Abrir no Drive</a></div>`;
  box.after(d);
  const s=document.createElement('div');s.className='dlg';s.id='drv';s.hidden=true;
  s.innerHTML=`<div class="box"><h3>Cópia no Google Drive</h3>
  <p style="margin-bottom:14px">Uma vez só: você cria um script na sua conta Google e o app passa a copiar as notas sozinho.</p>
  <a id="drvGo" href="https://script.google.com/home/projects/create" target="_blank" rel="noopener" style="display:flex;align-items:center;justify-content:center;min-height:48px;border-radius:12px;font-weight:600;text-decoration:none;margin-bottom:14px;background:var(--ink);color:var(--bg)">Copiar e abrir o Google</a>
  <ol style="margin:0 0 14px;padding-left:20px;font-size:15px;line-height:1.45;display:grid;gap:6px">
   <li>Cole no lugar do que estiver lá.</li>
   <li><b>Implantar</b> › <b>Nova implantação</b> › <b>App da Web</b>, com acesso para <b>Qualquer pessoa</b>.</li>
   <li>Autorize: <b>Avançado</b> › <b>Acessar</b> › <b>Permitir</b>.</li>
   <li>Abra o link do app da Web e toque em <b>Ligar no Notas</b>.</li>
  </ol>
  <textarea id="drvTxt" readonly hidden style="width:100%;min-height:90px;border:1px solid var(--line);border-radius:10px;padding:8px;background:var(--bg);font:12px/1.3 monospace;margin-bottom:12px"></textarea>
  <div id="drvMan" hidden><input class="tx" id="drvUrl" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" spellcheck="false"></div>
  <p id="drvMsg" style="font-size:14px;margin:0 0 12px" hidden></p>
  <div class="row"><button id="drvHand" style="margin-right:auto">Colar endereço</button><button id="drvNo">Fechar</button><button id="drvOk" class="pri" style="padding:0 14px;font-weight:600" hidden>Ligar</button></div></div>`;
  document.body.appendChild(s);
  const showHand=v=>{$('drvMan').hidden=!v;$('drvOk').hidden=!v;$('drvHand').hidden=v};
  $('drvSet').onclick=()=>{$('drvUrl').value=cfg.url||'';$('drvMsg').hidden=true;$('drvTxt').hidden=true;showHand(false);$('bak').hidden=true;s.hidden=false};
  $('drvNo').onclick=()=>{s.hidden=true};
  $('drvHand').onclick=()=>{showHand(true);$('drvUrl').focus()};
  // copia o script e abre o Google numa aba nova (o link faz a abertura; a cópia começa antes, com a tela ainda em foco)
  $('drvGo').onclick=e=>{const t=scriptText();
    if(!navigator.clipboard){e.preventDefault();fallback(t);return}
    navigator.clipboard.writeText(t).then(()=>A.toast('Script copiado. Cole no editor do Google.'),()=>fallback(t))};
  function fallback(t){const x=$('drvTxt');x.value=t;x.hidden=false;x.focus();x.select();A.toast('Não consegui copiar sozinho: selecione o texto e copie')}
  $('drvOk').onclick=async()=>{
    const m=$('drvMsg');m.hidden=false;m.textContent='Testando…';$('drvOk').disabled=true;
    try{await connect($('drvUrl').value);s.hidden=true;A.toast('Cópia no Drive ligada. Enviando as notas…')}
    catch(e){m.textContent=connMsg(e)}
    finally{$('drvOk').disabled=false}
  };
  $('drvNow').onclick=()=>{if(!navigator.onLine){A.toast('Sem internet agora');return}
    Object.keys(st.big).forEach(id=>{if(A.notes()[id])pend.pdf[id]=1});st.big={};saveSt();savePend();
    if(cfg.daily&&cfg.daily.big)cfg.daily=null;saveCfg();
    A.toast('Enviando para o Drive…');soon(0)};
  $('drvOff').onclick=async()=>{if(await A.ask('Desligar a cópia no Drive?','O que já está no Drive continua lá. As notas novas ficam só neste tablet.',false,'Desligar',true)){cfg.on=false;saveCfg();render()}};
  // o diálogo de backup mostra a situação do Drive sempre que abre
  new MutationObserver(()=>{if(!$('bak').hidden)render()}).observe($('bak'),{attributes:true,attributeFilter:['hidden']});
  render();
}
build();

// volta da página do script: #drive=<endereço>
async function fromHash(){
  const h=location.hash;if(!h.startsWith('#drive='))return;
  let u='';try{u=decodeURIComponent(h.slice(7))}catch(e){}
  try{history.replaceState(null,'',location.pathname+location.search)}catch(e){}
  A.toast('Ligando a cópia no Drive…');
  try{await connect(u);A.toast('Cópia no Drive ligada. Enviando as notas…')}
  catch(e){$('drvSet').click();$('drvUrl').value=normUrl(u);$('drvMan').hidden=false;$('drvOk').hidden=false;$('drvHand').hidden=true;const m=$('drvMsg');m.hidden=false;m.textContent=connMsg(e)}
}
addEventListener('hashchange',fromHash);
fromHash();

// aviso se faz tempo que não consegue enviar
if(on()&&cfg.err&&cfg.ok&&Date.now()-cfg.ok>2*864e5&&ld('notas-drive-warn',0)!==day()){
  sv('notas-drive-warn',day());setTimeout(()=>A.toast('Faz alguns dias que não consigo gravar no Drive. Veja em Backup.'),4000)}

// para testes
window.NotasDrive={run,soon,connect,normUrl,html2md,mdText,indexText,scriptText,pend:()=>pend,cfg:()=>cfg,st:()=>st,dailyDue,baseName};
})();
