/* Notas — cópia automática no Google Drive.
   O app conversa direto com o Google Drive, como qualquer app: o dono toca em "Conectar ao Google Drive",
   escolhe a conta, permite e dá o nome da pasta (o app cria a pasta no Meu Drive; depois dá para movê-la). O acesso é só aos arquivos que o próprio app cria (drive.file).

   O que vai para o Drive, na pasta escolhida:
   - notas/<pasta do app>/<título> (<id>).md   texto de cada nota (título, pasta, datas e o texto digitado)
   - notas/<pasta do app>/<título> (<id>).pdf  a mesma nota em PDF, com a escrita à mão, os PDFs e as imagens
     As pastas do app viram subpastas de notas/ (nota sem pasta fica direto em notas/). Mover a nota de pasta no app
     move os arquivos no Drive; renomear a pasta renomeia a do Drive; pasta apagada no app (que fica vazia) vai para a
     lixeira do Drive. Antes os PDFs ficavam em pdf/: eles passam para junto do .md e a pasta pdf/ vazia vai para a lixeira.
   - backups/notas-backup-AAAA-MM-DD.notas   backup completo (o mesmo do botão Backup), um por dia;
                                              guarda os dos últimos 14 dias e um por semana até 4 meses
   - apagadas/   notas excluídas para sempre no app (nada é apagado do Drive). Nota na lixeira do app continua na pasta dela.
   - _indice.json  lista das notas, com os nomes dos arquivos
   Quando: até 2 minutos depois de uma mudança, ao fechar a nota e ao sair do app. Sem internet, espera e envia depois.

   O Google só deixa um site guardar o acesso por cerca de 1 hora. Quando vence, o app pede de novo no próximo toque
   fora da área de escrita (a janela do Google aparece e some sozinha). Se não der, mostra "Reconectar" no Backup.
   No tablet (app instalado em tela cheia, Android) a janela do Google não consegue voltar para o app. Lá o app vai
   até a página do Google e volta (sem janela): ao conectar, ao tocar em Reconectar e, sozinho, ao abrir o app
   quando o acesso venceu (se o Google pedir a pessoa, fica o botão Reconectar).
   O estado aparece sempre: na linha "Salvo neste aparelho · Drive …" da tela inicial e no Backup. */
(()=>{
const A=window.NotasApp;
if(!A||(window.claude&&claude.use))return; // dentro do Claude o app já sincroniza pela conta Claude

// Registro do app no Google (passo único do dono). Não são senhas: o Google só aceita estes valores vindos de airtonfa.github.io.
const GOOGLE={clientId:'680368973560-hc717bhcajekehg7eo3ptm8dqsqd4iou.apps.googleusercontent.com'};
const G=Object.assign({},GOOGLE,window.NOTAS_GOOGLE||{});
const configured=()=>!!G.clientId;

const CFG='notas-drive2',PEND='notas-drive-pend',ST='notas-drive-st',TOK='notas-drive-tok',BAKPREF='notas-tab-lastbak';
const ROOT='Notas (backup automático)',FOLDER='application/vnd.google-apps.folder';
const ld=(k,d)=>{try{return JSON.parse(localStorage.getItem(k)||'null')||d}catch(e){return d}};
const sv=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
let cfg=ld(CFG,{}),pend=ld(PEND,{md:{},pdf:{},del:{}}),st=ld(ST,{pdf:{},missing:{}}),tok=ld(TOK,null);
['md','pdf','del'].forEach(k=>{if(!pend[k]||typeof pend[k]!=='object'||Array.isArray(pend[k]))pend[k]={}});
if(!Array.isArray(pend.ren))pend.ren=[]; // pastas renomeadas no app, esperando para renomear no Drive
if(!st.missing)st.missing={};if(!st.pdf)st.pdf={};
if(!cfg.ids||typeof cfg.ids!=='object')cfg.ids={};
if(!cfg.loc||typeof cfg.loc!=='object')cfg.loc={}; // em que subpasta está cada arquivo de nota (md:/pdf:<id>)
const saveCfg=()=>sv(CFG,cfg),savePend=()=>sv(PEND,pend),saveSt=()=>sv(ST,st);
const on=()=>!!(configured()&&cfg.on&&cfg.folder&&cfg.folder.id);
// conta conectada (com ou sem a cópia automática): as notas compartilhadas (sync.js) usam o mesmo acesso
const linked=()=>!!(configured()&&(on()||cfg.linked));
const syncWants=()=>!!(window.NotasSync&&NotasSync.wantsAuth());
const $=s=>document.getElementById(s);
const err=(code,msg)=>Object.assign(new Error(msg||code),{code});

/* ---------- acesso do Google (Google Identity Services) ---------- */
const loaded={};
function loadScript(src){
  if(!loaded[src])loaded[src]=new Promise((res,rej)=>{const s=document.createElement('script');s.src=src;s.async=true;s.onload=res;s.onerror=()=>{delete loaded[src];rej(err('rede','script'))};document.head.appendChild(s)});
  return loaded[src];
}
const tokOk=()=>!!(tok&&tok.access&&tok.exp-60000>Date.now());
const SCOPE='https://www.googleapis.com/auth/drive.file';
let client=null,waiting=null;
async function askToken(first){
  if(!navigator.onLine)throw err('offline');
  await loadScript('https://accounts.google.com/gsi/client');
  if(!client)client=google.accounts.oauth2.initTokenClient({client_id:G.clientId,scope:SCOPE,
    callback:r=>{const w=waiting;waiting=null;if(!w)return;
      if(r&&r.access_token){tok={access:r.access_token,exp:Date.now()+(+r.expires_in||3600)*1000};sv(TOK,tok);w.res(tok)}
      else w.rej(err('auth',r&&r.error||'negado'))},
    error_callback:e=>{const w=waiting;waiting=null;if(w)w.rej(err('auth',e&&e.type||'fechado'))}});
  return new Promise((res,rej)=>{
    if(waiting)waiting.rej(err('auth','substituído'));
    const tm=setTimeout(()=>{if(waiting&&waiting.own===res){waiting=null;rej(err('auth','sem resposta'))}},3*60000); // a janela não voltou
    waiting={own:res,res:v=>{clearTimeout(tm);res(v)},rej:e=>{clearTimeout(tm);rej(e)}};
    const o={prompt:first?'select_account':''};if(cfg.email&&!first)o.login_hint=cfg.email;
    client.requestAccessToken(o);
  });
}
/* ---------- ida e volta pela página do Google (tablet / app instalado) ---------- */
const mm=q=>{try{return !!matchMedia(q).matches}catch(e){return false}};
const viaPage=()=>!!G.redirect||/Android/i.test(navigator.userAgent||'')||mm('(display-mode: fullscreen)')||mm('(display-mode: standalone)');
const RD='notas-drive-volta',BACK=new URL('./',location.href).href; // https://airtonfa.github.io/notas-tab/
async function goGoogle(kind){ // connect: escolhe a conta | reconnect: com a pessoa | renew: sozinho, sem tela
  if(!navigator.onLine)throw err('offline');
  const a=new Uint8Array(16);crypto.getRandomValues(a);
  const state=Array.from(a,b=>b.toString(16).padStart(2,'0')).join('');
  sv(RD,{state,kind,at:Date.now()});
  try{const c=A.curId&&A.curId(),r=ld('notas-reabrir',null);if(c&&!(r&&Date.now()-r.at<60000))sv('notas-reabrir',{id:c,at:Date.now()})}catch(e){} // volta para a mesma nota
  cfg.autoAt=Date.now();saveCfg();
  try{await A.flushNow()}catch(e){}
  const p=new URLSearchParams({client_id:G.clientId,redirect_uri:BACK,response_type:'token',scope:SCOPE,include_granted_scopes:'true',state});
  if(kind==='connect'||kind==='link')p.set('prompt','select_account');
  else{if(kind==='renew')p.set('prompt','none');if(cfg.email)p.set('login_hint',cfg.email)}
  (G.go||(u=>location.assign(u)))('https://accounts.google.com/o/oauth2/v2/auth?'+p.toString());
  return new Promise(()=>{}); // a página sai daqui e volta pelo endereço do app
}
function takeReturn(){
  const h=location.hash||'';if(!/^#(.*&)?(access_token|error)=/.test(h))return null;
  const q=new URLSearchParams(h.slice(1));
  try{history.replaceState(history.state,'',location.pathname+location.search)}catch(e){} // o acesso não fica no endereço
  const r=ld(RD,null);sv(RD,null);
  if(!r||!r.state||q.get('state')!==r.state)return {kind:r&&r.kind||'connect',error:'state'};
  const t=q.get('access_token');
  if(t){tok={access:t,exp:Date.now()+(+q.get('expires_in')||3600)*1000};sv(TOK,tok);return {kind:r.kind,ok:true}}
  return {kind:r.kind,error:q.get('error')||'erro'};
}
function noteFail(e){cfg.connErr={at:Date.now(),code:e&&e.code||'',msg:String(e&&e.message||e||'')};saveCfg()}

// sem toque da pessoa não dá para abrir a janela do Google: marca e espera o próximo toque
async function token(){
  if(tokOk())return tok.access;
  if(!cfg.needAuth){cfg.needAuth=true;saveCfg()}
  throw err('auth','precisa renovar');
}
let lastTry=0;
async function renew(){
  lastTry=Date.now();
  if(viaPage())return goGoogle('reconnect');
  await askToken(false);
  cfg.needAuth=false;saveCfg();render();
}

/* ---------- API do Drive ---------- */
const API='https://www.googleapis.com/drive/v3/',UP='https://www.googleapis.com/upload/drive/v3/files';
async function call(url,o={},retry=true){
  const t=await token();
  const ac=new AbortController(),tm=setTimeout(()=>ac.abort(),180000);
  let r;
  try{r=await fetch(url,{...o,headers:{...(o.headers||{}),Authorization:'Bearer '+t},signal:ac.signal})}
  catch(e){throw err('rede',e&&e.message)}
  finally{clearTimeout(tm)}
  if(r.status===401){tok=null;sv(TOK,null);if(retry&&tokOk())return call(url,o,false);cfg.needAuth=true;saveCfg();throw err('auth','401')}
  if(r.status===404)throw err('404');
  if(!r.ok){let t='';try{t=(await r.text()).slice(0,200)}catch(e){}throw err('http','HTTP '+r.status+' '+t)}
  return r;
}
const json=async(url,o)=>(await call(url,o)).json();
const meta=(id,fields)=>json(API+'files/'+id+'?fields='+(fields||'id,trashed'));
async function makeFolder(name,parent){
  return (await json(API+'files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mimeType:FOLDER,parents:[parent]})})).id;
}
// subpasta dentro da pasta escolhida, em níveis ('notas/Trabalho'); o id fica guardado, então renomear no Drive não quebra nada
const seen=new Set(); // pastas já conferidas neste envio
async function sub(path){
  if(!path)return cfg.folder.id;
  const parts=path.split('/');let parent=cfg.folder.id,k='dir:';
  for(let i=0;i<parts.length;i++){
    k+=(i?'/':'')+parts[i];let id=cfg.ids[k];
    if(id&&!seen.has(id)){try{const m=await meta(id);if(m.trashed)id=null}catch(e){if(e.code==='404')id=null;else throw e}}
    if(!id){id=await makeFolder(parts[i],parent);cfg.ids[k]=id;saveCfg()}
    seen.add(id);parent=id;
  }
  return parent;
}
// onde fica cada arquivo de nota: os antigos (de antes das pastas) estão em notas/ e pdf/
const defLoc=k=>k.startsWith('md:')?'notas':k.startsWith('pdf:')?'pdf':null;
const locOf=k=>cfg.loc[k]||defLoc(k);
// muda o arquivo de pasta no Drive (sem reenviar); false se o arquivo sumiu do Drive (aí ele é criado de novo)
async function moveTo(key,path){
  const id=cfg.ids[key];if(!id)return false;
  let m;try{m=await meta(id,'id,parents,trashed')}catch(e){if(e.code!=='404')throw e;m=null}
  if(!m||m.trashed){delete cfg.ids[key];delete cfg.loc[key];saveCfg();return false}
  const np=await sub(path),ps=m.parents||[],old=ps.filter(p=>p!==np);
  if(!ps.includes(np)||old.length)
    await json(API+'files/'+id+'?addParents='+np+(old.length?'&removeParents='+old.join(','):'')+'&fields=id',{method:'PATCH',headers:{'Content-Type':'application/json'},body:'{}'});
  if(defLoc(key))cfg.loc[key]=path;saveCfg();return true;
}
// grava um arquivo por cima do mesmo (pelo id guardado) ou cria um novo
async function put(key,pasta,nome,tipo,body){
  const blob=body instanceof Blob?body:new Blob([body],{type:tipo});
  let id=cfg.ids[key];
  for(let i=0;i<2;i++){
    try{
      if(id&&defLoc(key)&&locOf(key)!==pasta){await moveTo(key,pasta);id=cfg.ids[key]} // a nota mudou de pasta
      const parent=id?null:await sub(pasta);
      const m=id?{name:nome}:{name:nome,mimeType:tipo,parents:[parent]};
      let r;
      if(blob.size<=5*1024*1024){
        const b='notas'+Math.random().toString(36).slice(2);
        const mp=new Blob(['--'+b+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(m)+'\r\n--'+b+'\r\nContent-Type: '+tipo+'\r\n\r\n',blob,'\r\n--'+b+'--'],{type:'multipart/related; boundary='+b});
        r=await json((id?UP+'/'+id:UP)+'?uploadType=multipart&fields=id',{method:id?'PATCH':'POST',headers:{'Content-Type':'multipart/related; boundary='+b},body:mp});
      }else{
        const s=await call((id?UP+'/'+id:UP)+'?uploadType=resumable&fields=id',{method:id?'PATCH':'POST',headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':tipo,'X-Upload-Content-Length':String(blob.size)},body:JSON.stringify(m)});
        const loc=s.headers.get('Location');if(!loc)throw err('http','sem endereço de envio');
        r=await json(loc,{method:'PUT',headers:{'Content-Type':tipo},body:blob});
      }
      if(!id||r.id!==id){cfg.ids[key]=r.id;if(defLoc(key))cfg.loc[key]=pasta;saveCfg()}
      return r.id;
    }catch(e){if(e.code==='404'&&id){delete cfg.ids[key];delete cfg.loc[key];id=null;saveCfg();continue}throw e} // apagado no Drive: cria de novo
  }
}
// nota excluída para sempre: os arquivos vão para "apagadas"
async function moveAway(key){
  if(!cfg.ids[key])return;
  await moveTo(key,'apagadas');
  delete cfg.ids[key];delete cfg.loc[key];saveCfg();
}
// pasta renomeada no app: renomeia a mesma pasta no Drive (se já existe uma com o nome novo, as notas mudam para ela)
async function renameDir(de,para){
  const a='notas/'+fname(de),b='notas/'+fname(para);if(a===b)return;
  const id=cfg.ids['dir:'+a];if(!id||cfg.ids['dir:'+b])return;
  try{await json(API+'files/'+id+'?fields=id',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:fname(para)})})}
  catch(e){if(e.code==='404'){delete cfg.ids['dir:'+a];saveCfg();return}throw e}
  cfg.ids['dir:'+b]=id;delete cfg.ids['dir:'+a];
  Object.keys(cfg.loc).forEach(k=>{if(cfg.loc[k]===a)cfg.loc[k]=b});saveCfg();
}
// pastas do Drive que não existem mais no app (e a antiga pdf/): quando não têm mais nada, vão para a lixeira do Drive
async function dropDirs(want){
  for(const k of Object.keys(cfg.ids)){
    const m=/^dir:(pdf|notas\/([^/]+))$/.exec(k);if(!m||(m[2]&&want.has(m[2])))continue;
    const path=k.slice(4);
    if(Object.keys(cfg.ids).some(x=>defLoc(x)&&locOf(x)===path))continue; // ainda tem nota lá
    const id=cfg.ids[k];
    const r=await json(API+'files?q='+encodeURIComponent("'"+id+"' in parents and trashed=false")+'&fields=files(id)&pageSize=1');
    if(!(r.files||[]).length){
      try{await json(API+'files/'+id+'?fields=id',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({trashed:true})})}
      catch(e){if(e.code!=='404')throw e}
    }
    delete cfg.ids[k];saveCfg(); // com algo dentro (posto por você no Drive): a pasta fica lá, o app só deixa de usar
  }
}
// backups: guarda todos os dos últimos 14 dias e o último de cada semana até 120 dias; os outros vão para a lixeira do Drive
async function prune(){
  const pid=await sub('backups');
  const r=await json(API+'files?q='+encodeURIComponent("'"+pid+"' in parents and trashed=false")+'&fields=files(id,name)&pageSize=1000');
  const dia=864e5,agora=Date.now(),lista=[],semana={},sem=t=>Math.floor((t/dia+3)/7);
  (r.files||[]).forEach(f=>{const m=/^notas-backup-(\d{4})-(\d{2})-(\d{2})\.notas$/.exec(f.name);if(m)lista.push({f,t:Date.UTC(+m[1],m[2]-1,+m[3])})});
  lista.forEach(x=>{const w=sem(x.t);if(!semana[w]||semana[w].t<x.t)semana[w]=x});
  for(const x of lista){const idade=Math.floor((agora-x.t)/dia);
    if(idade>14&&(semana[sem(x.t)]!==x||idade>120))await json(API+'files/'+x.f.id+'?fields=id',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({trashed:true})})}
}

/* ---------- o que vai para o Drive ---------- */
const safe=s=>(s||'').replace(/[^\p{L}\p{N} ._,()-]+/gu,' ').replace(/\s+/g,' ').trim().slice(0,80);
const baseName=n=>(safe(n.title)||'Sem título')+' ('+n.id+')';
const fname=x=>safe(x)||'Pasta';
const dirOf=n=>'notas'+(n.folder?'/'+fname(n.folder):''); // a pasta da nota no Drive
const appFolders=()=>new Set(((A.folders&&A.folders())||[]).map(fname));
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
    if(pdfWorth(n))L.push('- Versão com a escrita à mão: '+baseName(n)+'.pdf (nesta mesma pasta)')}
  if(srcs.length)L.push('- Arquivos: '+srcs.join(', '));
  const body=html2md(n.html)||(n.txt||'');
  if(body)L.push('','---','',body);
  return L.join('\n')+'\n';
}
function indexText(){
  const notes=Object.values(A.notes()).sort((a,b)=>(b.updated||0)-(a.updated||0));
  return JSON.stringify({app:'notas-tab',atualizado:new Date().toISOString(),
    leiaMe:'Cada nota tem um .md (texto) em notas/, dentro da subpasta com o nome da pasta dela no app, e, quando tem escrita à mão, PDF ou imagem, um .pdf ao lado. O backup completo, que o app importa de volta, fica em backups/.',
    notas:notes.map(n=>({id:n.id,titulo:n.title||'',pasta:n.folder||'',criada:n.created?new Date(n.created).toISOString():null,editada:n.updated?new Date(n.updated).toISOString():null,
      lixeira:!!n.trashed,folhas:(n.pages||[]).length,folhasComEscrita:inkPages(n),texto:dirOf(n)+'/'+baseName(n)+'.md',
      pdf:st.pdf[n.id]&&pdfWorth(n)?dirOf(n)+'/'+baseName(n)+'.pdf':null,arquivos:Object.values(n.srcs||{}).map(s=>s&&s.name).filter(Boolean)}))},null,1);
}

/* ---------- envio ---------- */
let busy=false,timer=null,timerAt=0;
function soon(ms){if(!on())return;const at=Date.now()+ms;if(timer&&timerAt<=at)return;clearTimeout(timer);timerAt=at;timer=setTimeout(()=>{timer=null;run()},ms)}
const pendingCount=()=>new Set([...Object.keys(pend.md),...Object.keys(pend.pdf)].filter(id=>A.notes()[id])).size;
const hasWork=()=>pendingCount()||Object.keys(pend.del).length||pend.ren.length||(on()&&dailyDue());
function dailyDue(){
  const d=cfg.daily,le=A.lastEdit();
  if(!d)return true;
  if(le<=d.edit)return false;               // nada mudou desde o último
  return d.day!==day()||Date.now()-d.at>6*36e5; // um por dia, atualizado no máximo a cada 6 horas
}
async function run(){
  if(!on()||busy)return;
  if(!navigator.onLine){render();return}
  if(!tokOk()){if(!cfg.needAuth&&hasWork()){cfg.needAuth=true;saveCfg()}render();return} // espera o próximo toque
  busy=true;let more=false;seen.clear();
  try{
    await A.flushNow();
    const notes=A.notes();
    // excluídas para sempre
    const dels=Object.keys(pend.del).length;
    for(const id of Object.keys(pend.del)){await moveAway('md:'+id);await moveAway('pdf:'+id);delete pend.del[id];delete st.pdf[id];savePend();saveSt()}
    // pastas: renomeadas no app são renomeadas no Drive; as novas (mesmo vazias) aparecem lá
    while(pend.ren.length){const r=pend.ren[0];await renameDir(r.de,r.para);pend.ren.shift();savePend()}
    const want=appFolders();
    for(const x of want)if(!cfg.ids['dir:notas/'+x])await sub('notas/'+x);
    // notas que mudaram de pasta (e os arquivos de antes das pastas): mudam de pasta no Drive, sem reenviar
    let moved=0;
    for(const n of Object.values(notes)){const to=dirOf(n);
      for(const k of ['md:'+n.id,'pdf:'+n.id])if(cfg.ids[k]&&locOf(k)!==to){moved++;
        if(!await moveTo(k,to)){(k[0]==='m'?pend.md:pend.pdf)[n.id]=1;savePend()}}}
    await dropDirs(want);
    // textos: as notas que mudaram e o índice
    Object.keys(pend.md).forEach(id=>{if(!notes[id])delete pend.md[id]});
    const ids=Object.keys(pend.md);
    for(const id of ids){
      const n=notes[id],u=n.updated;
      await put('md:'+id,dirOf(n),baseName(n)+'.md','text/markdown',mdText(n));
      if(notes[id]===n&&n.updated===u){delete pend.md[id];savePend()}
    }
    if(ids.length||dels||moved||!cfg.indexAt)await sendIndex();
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
        await put('pdf:'+pid,dirOf(n),baseName(n)+'.pdf','application/pdf',new Blob([bytes],{type:'application/pdf'}));
        const first=!st.pdf[pid];st.pdf[pid]=u;saveSt();
        if(notes[pid]===n&&n.updated===u){delete pend.pdf[pid];savePend()}
        if(first)await sendIndex();
      }
    }
    more=Object.keys(pend.pdf).some(id=>document.hidden||A.curId()!==id);
    // backup completo do dia (o mesmo arquivo do botão Backup)
    if(!more&&dailyDue()){
      const edit=A.lastEdit(),d=day(),r=await A.backupBlob();
      await put('backup:'+d,'backups','notas-backup-'+d+'.notas','application/octet-stream',r.blob);
      cfg.daily={day:d,at:Date.now(),edit};
      Object.keys(cfg.ids).forEach(k=>{if(k.startsWith('backup:')&&k!=='backup:'+d)delete cfg.ids[k]});
      saveCfg();
      sv(BAKPREF,{at:Date.now(),edit,drive:true});try{A.bakDue()}catch(e){}
      try{await prune()}catch(e){if(e.code==='auth')throw e}
    }
    cfg.ok=Date.now();cfg.err=null;
  }catch(e){
    if(e&&e.code==='auth'){cfg.needAuth=true}
    else{cfg.err={at:Date.now(),code:e&&e.code||'',msg:String(e&&e.message||e)};soon(5*60000)}
  }finally{busy=false;saveCfg();render();if(more&&!cfg.err&&tokOk())soon(1500)}
}
async function sendIndex(){
  await put('indice','','_indice.json','application/json',indexText());
  cfg.indexAt=Date.now();
}

/* ---------- quando enviar ---------- */
addEventListener('notas:mudou',e=>{const id=e.detail;if(!id)return;pend.md[id]=1;pend.pdf[id]=1;savePend();soon(120000)});
addEventListener('notas:meta',e=>{const id=e.detail;if(!id)return;pend.md[id]=1;savePend();soon(20000)}); // só pasta/lixeira: move e atualiza o texto, sem refazer o PDF
addEventListener('notas:pasta',e=>{const d=e.detail||{};if(d.de&&d.para){pend.ren.push({de:d.de,para:d.para});savePend()}soon(20000)});
addEventListener('notas:apagou',e=>{const id=e.detail;if(!id)return;delete pend.md[id];delete pend.pdf[id];pend.del[id]=1;savePend();soon(5000)});
addEventListener('notas:fechou',()=>soon(3000));
let hiddenAt=0;
document.addEventListener('visibilitychange',()=>{if(document.hidden){hiddenAt=Date.now();soon(0)}else{soon(5000);if(hiddenAt&&Date.now()-hiddenAt>5*60000)setTimeout(autoRenew,300)}});
addEventListener('online',()=>soon(2000));
addEventListener('offline',()=>render());
setInterval(()=>{if(hasWork())soon(0)},10*60000);
if(on())soon(8000);
if(linked()&&!viaPage())loadScript('https://accounts.google.com/gsi/client').catch(()=>{}); // já carregado, para a janela do Google abrir no próximo toque
// no tablet: ao abrir o app com o acesso vencido, vai ao Google e volta sozinho (sem tela, se o Google deixar)
function autoRenew(){
  if(!viaPage()||!linked()||tokOk()||!navigator.onLine||!(hasWork()||syncWants()))return;
  if(cfg.autoFail&&Date.now()-cfg.autoFail<6*36e5)return; // o Google pediu a pessoa: espera o Reconectar
  if(cfg.autoAt&&Date.now()-cfg.autoAt<10*60000)return;
  goGoogle('renew').catch(()=>{});
}
// acesso vencido: renova no próximo toque de dedo fora da área de escrita (nunca com a caneta, nunca no meio da escrita)
const WRITING='.page,#sheetw,#ed,canvas,.tink';
document.addEventListener('pointerup',e=>{
  if(!linked()||tokOk()||viaPage()||e.pointerType==='pen'||!navigator.onLine)return;
  if(e.target&&e.target.closest&&e.target.closest(WRITING+',#drv,#bak,#shDlg,#syRe'))return;
  if(!(hasWork()||syncWants())||Date.now()-lastTry<10*60000)return;
  renew().then(()=>{soon(300);signal()},()=>render());
},true);

/* ---------- para as notas compartilhadas (sync.js) ---------- */
// avisa que a conta acabou de ser conectada ou reconectada
function signal(){try{dispatchEvent(new Event('notas:google'))}catch(e){}}
// conectar só a conta Google, sem ligar a cópia automática (o computador, por exemplo)
async function link(){
  cfg.connTry=Date.now();saveCfg();
  if(viaPage())return goGoogle('link');
  await askToken(true);
  await finishLink();
}
async function finishLink(){
  cfg.linked=true;cfg.connErr=null;cfg.needAuth=false;saveCfg();
  try{const u=await json(API+'about?fields=user(emailAddress)');cfg.email=u.user&&u.user.emailAddress||cfg.email||'';saveCfg()}catch(e){}
  render();A.toast('Conta Google conectada'+(cfg.email?': '+cfg.email:''));signal();
}
// envia um arquivo (novo, ou por cima do mesmo id); devolve os campos pedidos (id, version)
async function upload(id,m,blob,tipo,fields){
  fields=fields||'id';
  if(blob.size<=5*1024*1024){
    const b='notas'+Math.random().toString(36).slice(2),mm=id?Object.assign({},m):Object.assign({mimeType:tipo},m);
    if(id)delete mm.parents;
    const mp=new Blob(['--'+b+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(mm)+'\r\n--'+b+'\r\nContent-Type: '+tipo+'\r\n\r\n',blob,'\r\n--'+b+'--'],{type:'multipart/related; boundary='+b});
    return json((id?UP+'/'+id:UP)+'?uploadType=multipart&fields='+encodeURIComponent(fields),{method:id?'PATCH':'POST',headers:{'Content-Type':'multipart/related; boundary='+b},body:mp});
  }
  const mm=Object.assign({},m);if(id)delete mm.parents;else mm.mimeType=tipo;
  const s=await call((id?UP+'/'+id:UP)+'?uploadType=resumable&fields='+encodeURIComponent(fields),{method:id?'PATCH':'POST',headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':tipo,'X-Upload-Content-Length':String(blob.size)},body:JSON.stringify(mm)});
  const loc=s.headers.get('Location');if(!loc)throw err('http','sem endereço de envio');
  return json(loc,{method:'PUT',headers:{'Content-Type':tipo},body:blob});
}

/* ---------- tela ---------- */
const BTN='border:1px solid var(--line);border-radius:10px;min-height:40px;padding:0 12px;font-weight:600';
function msgErr(e){
  if(!e)return '';
  if(e.code==='rede')return 'Não consegui falar com o Google. Vou tentar de novo.';
  return 'Erro ao enviar: '+String(e.msg||'').slice(0,140);
}
function whyConn(c){
  const m=String(c.msg||c.code||'');
  if(c.code==='offline')return 'estava sem internet';
  if(/popup_failed_to_open/.test(m))return 'a janela do Google não abriu';
  if(/popup_closed|fechado/.test(m))return 'a janela do Google foi fechada antes de terminar';
  if(/access_denied|negado/.test(m))return 'o acesso não foi permitido no Google';
  if(/sem resposta/.test(m))return 'o Google não respondeu de volta';
  if(/state/.test(m))return 'a volta do Google não foi reconhecida';
  if(c.code==='rede')return 'não consegui falar com o Google';
  return 'o Google respondeu "'+m.slice(0,60)+'"';
}
const quando=t=>{const d=new Date(t),h=String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
  return day(t)===day()?'hoje às '+h:day(t)===day(Date.now()-864e5)?'ontem às '+h:dt(t)};
function info(){
  if(!configured())return 'Ainda não disponível neste app.';
  if(!on()){
    let t='Desligada. As notas ficam só neste tablet, a não ser que você salve um backup.';
    const c=cfg.connErr,tr=cfg.connTry||0;
    if(c&&c.at>=tr)t+=' A última tentativa de conectar ('+quando(c.at)+') não deu certo: '+whyConn(c)+'. Toque em Conectar para tentar de novo.';
    else if(tr&&Date.now()-tr>3*60000)t+=' A última tentativa de conectar ('+quando(tr)+') não terminou. Toque em Conectar para tentar de novo.';
    return t;
  }
  const p=pendingCount(),parts=['Ligada.'];
  if(cfg.email)parts.push('Conta: '+cfg.email+'.');
  parts.push('Pasta: '+(cfg.folder.name||ROOT)+'.');
  parts.push(cfg.ok?'Última cópia: '+quando(cfg.ok)+'.':'Ainda não enviou nada.');
  if(p)parts.push(p===1?'1 nota esperando para ir.':p+' notas esperando para ir.');
  if(!navigator.onLine)parts.push('Sem internet agora: envia quando a conexão voltar.');
  else if(!tokOk()&&cfg.needAuth&&hasWork())parts.push(viaPage()?'O acesso ao Drive venceu: toque em Reconectar (o app vai ao Google e volta).':'O acesso ao Drive venceu: toque em Reconectar.');
  if(cfg.err&&(!cfg.ok||cfg.err.at>cfg.ok))parts.push(msgErr(cfg.err));
  const miss=Object.keys(st.missing).filter(id=>A.notes()[id]).length;
  if(miss)parts.push(miss===1?'1 nota ficou sem PDF porque um arquivo dela não está neste tablet.':miss+' notas ficaram sem PDF porque arquivos delas não estão neste tablet.');
  return parts.join(' ');
}
function syncLine(){
  const s=$('sync');if(!s||!configured())return;
  let x=$('drvSync');if(!x){x=document.createElement('span');x.id='drvSync';s.appendChild(x)}
  x.textContent=!on()?(cfg.linked?'· Cópia no Drive desligada':'· Drive desligado')
    :cfg.err&&(!cfg.ok||cfg.err.at>cfg.ok)?'· Drive com erro (veja em Backup)'
    :!tokOk()&&cfg.needAuth&&hasWork()?'· Drive: toque em Reconectar no Backup'
    :pendingCount()&&!cfg.ok?'· Drive: enviando…'
    :cfg.ok?'· Drive: cópia '+quando(cfg.ok):'· Drive ligado';
}
function render(){
  syncLine();
  const i=$('drvInfo');if(!i)return;
  i.textContent=info();
  const ok=configured();
  $('drvSet').hidden=!ok||on();
  $('drvRe').hidden=!on()||tokOk()||!cfg.needAuth;
  $('drvNow').hidden=!on();$('drvPick').hidden=!on();$('drvOff').hidden=!on();
  const a=$('drvOpen');a.hidden=!on();if(on())a.href='https://drive.google.com/drive/folders/'+encodeURIComponent(cfg.folder.id);
}

// a pasta do backup: o app cria uma pasta no Meu Drive com o nome que a pessoa escolher.
// Depois dá para mover ou renomear a pasta no Drive à vontade: o app guarda o id, não o caminho.
async function pickFolder(){
  const q=A.ask('Pasta no Google Drive','Nome da pasta onde as notas vão ficar. Depois você pode mover ou renomear a pasta no Drive.',true,'Usar esta pasta');
  const i=$('dI');if(i){i.value=cfg.folder&&cfg.folder.name||ROOT;setTimeout(()=>{try{i.select()}catch(e){}},40)}
  const v=await q;
  if(v==null||v===false)return false;
  const name=String(v).trim()||ROOT;
  return {id:await makeFolder(name,'root'),name};
}
async function useFolder(f){
  if(!f){ // pasta padrão no Meu Drive
    const k='raiz';let id=cfg.ids[k];
    if(id){try{const m=await meta(id);if(m.trashed)id=null}catch(e){if(e.code==='404')id=null;else throw e}}
    if(!id){id=await makeFolder(ROOT,'root');cfg.ids[k]=id}
    f={id,name:ROOT};
  }
  const changed=!cfg.folder||cfg.folder.id!==f.id;
  cfg.folder=f;cfg.on=true;cfg.err=null;cfg.needAuth=false;
  if(changed){ // pasta nova: tudo vai de novo para lá
    Object.keys(cfg.ids).forEach(k=>{if(k!=='raiz')delete cfg.ids[k]});cfg.loc={};pend.ren=[];
    Object.values(A.notes()).forEach(n=>{pend.md[n.id]=1;if(pdfWorth(n))pend.pdf[n.id]=1});cfg.daily=null;cfg.indexAt=0;st.pdf={};savePend();saveSt();
  }
  saveCfg();render();soon(500);
  A.toast('Cópia no Drive ligada, na pasta '+f.name+'. Enviando as notas…');
}
const failMsg=e=>e&&e.code==='offline'?'Sem internet agora. Tente de novo com a conexão ligada.'
  :e&&e.code==='auth'?'O Google não deu acesso. Tente de novo.':'Não consegui falar com o Google. Tente de novo.';
async function connect(){
  cfg.connTry=Date.now();saveCfg();
  if(viaPage())return goGoogle('connect');
  await askToken(true);
  await finishConnect();
}
async function finishConnect(){
  cfg.connErr=null;saveCfg();
  try{ // o e-mail da conta só para mostrar qual conta está ligada
    const u=await json(API+'about?fields=user(emailAddress)');cfg.email=u.user&&u.user.emailAddress||'';saveCfg()
  }catch(e){}
  const f=await pickFolder();
  if(f===false){cfg.connTry=0;saveCfg();render();A.toast('Cópia no Drive não foi ligada: faltou o nome da pasta');return} // fechou sem escolher
  await useFolder(f);
  cfg.linked=true;saveCfg();signal();
}
// voltou da página do Google
async function afterReturn(b){
  if(b.ok){
    lastTry=Date.now();cfg.needAuth=false;cfg.autoFail=0;saveCfg();
    if(b.kind==='link'){await finishLink();return}
    if(b.kind==='connect'||(!on()&&!cfg.linked))await finishConnect();
    else{render();if(b.kind!=='renew')A.toast(on()?'Drive reconectado':'Conta Google reconectada');soon(300);signal()}
    return;
  }
  if(b.kind==='renew'){cfg.autoFail=Date.now();cfg.needAuth=true;saveCfg();render();return} // o Google quer a pessoa: fica o Reconectar
  const e=err(b.error==='state'?'auth':'auth',b.error);noteFail(e);render();A.toast('Não conectou ao Drive: '+whyConn(cfg.connErr)+'. Veja em Backup.');
}
function build(){
  const box=$('bInfo');if(!box||$('drvBox'))return;
  const d=document.createElement('div');d.id='drvBox';
  d.style.cssText='border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:0 0 12px;font-size:14px;line-height:1.4';
  d.innerHTML=`<b>Cópia automática no Google Drive</b><p id="drvInfo" style="margin:4px 0 8px;font-size:14px"></p>
  <div style="display:flex;gap:8px;flex-wrap:wrap">
   <button id="drvSet" style="${BTN};background:var(--ink);color:var(--bg);border-color:var(--ink)">Conectar ao Google Drive</button>
   <button id="drvRe" style="${BTN};background:var(--ink);color:var(--bg);border-color:var(--ink)" hidden>Reconectar</button>
   <button id="drvNow" style="${BTN}" hidden>Enviar agora</button>
   <button id="drvPick" style="${BTN}" hidden>Trocar pasta</button>
   <a id="drvOpen" target="_blank" rel="noopener" style="${BTN};display:inline-grid;place-items:center;color:var(--ink);text-decoration:none" hidden>Abrir no Drive</a>
   <button id="drvOff" style="${BTN}" hidden>Desconectar</button></div>`;
  box.after(d);
  const busyBtn=async(b,f)=>{b.disabled=true;try{await f()}catch(e){A.toast(failMsg(e))}finally{b.disabled=false;render()}};
  if(viaPage())$('drvRe').textContent='Reconectar';
  $('drvSet').onclick=e=>busyBtn(e.currentTarget,async()=>{try{await connect()}catch(x){noteFail(x);throw x}});
  $('drvRe').onclick=e=>busyBtn(e.currentTarget,async()=>{await renew();A.toast('Drive reconectado');soon(300);signal()});
  $('drvPick').onclick=e=>busyBtn(e.currentTarget,async()=>{if(!tokOk())await renew();const f=await pickFolder();if(f)await useFolder(f)});
  $('drvNow').onclick=e=>busyBtn(e.currentTarget,async()=>{if(!navigator.onLine){A.toast('Sem internet agora');return}
    if(!tokOk())await renew();A.toast('Enviando para o Drive…');soon(0)});
  $('drvOff').onclick=async()=>{if(await A.ask('Desconectar do Google Drive?','O que já está no Drive continua lá. As notas novas ficam só neste tablet.',false,'Desconectar',true)){
    cfg.on=false;cfg.linked=false;cfg.needAuth=false;saveCfg();
    try{if(tok&&window.google&&google.accounts)google.accounts.oauth2.revoke(tok.access,()=>{});
      else if(tok)fetch('https://oauth2.googleapis.com/revoke',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'token='+encodeURIComponent(tok.access)}).catch(()=>{})}catch(e){}
    tok=null;sv(TOK,null);render()}};
  // o diálogo de backup mostra a situação do Drive sempre que abre
  new MutationObserver(()=>{if(!$('bak').hidden){render();if(configured()&&!viaPage())loadScript('https://accounts.google.com/gsi/client').catch(()=>{})}}).observe($('bak'),{attributes:true,attributeFilter:['hidden']});
  render();
}
build();
const back=configured()?takeReturn():null;
if(back)setTimeout(()=>afterReturn(back).catch(e=>{noteFail(e);render();A.toast(failMsg(e))}),300);
else setTimeout(autoRenew,400);

// aviso se faz tempo que não consegue enviar
if(on()&&cfg.ok&&Date.now()-cfg.ok>2*864e5&&hasWork()&&ld('notas-drive-warn',0)!==day()){
  sv('notas-drive-warn',day());setTimeout(()=>A.toast(cfg.needAuth?'O acesso ao Drive venceu. Toque em qualquer lugar fora da folha ou veja em Backup.':'Faz alguns dias que não consigo gravar no Drive. Veja em Backup.'),4000)}

// para testes
window.NotasDrive={api:{API,UP,call,json,upload,linked,tokOk,link,renew:async()=>{await renew();signal()},email:()=>cfg.email||'',viaPage,event:signal,preload:()=>{if(configured()&&!viaPage())loadScript('https://accounts.google.com/gsi/client').catch(()=>{})}},run,isOn:on,dirOf,soon,viaPage,html2md,mdText,indexText,pend:()=>pend,cfg:()=>cfg,st:()=>st,dailyDue,baseName,tokOk,prune,expire:()=>{if(tok)tok.exp=0}};
})();
