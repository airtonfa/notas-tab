/* Notas — cópia automática no Google Drive.
   O app conversa direto com o Google Drive, como qualquer app: o dono toca em "Conectar ao Google Drive",
   escolhe a conta, permite e escolhe a pasta. O acesso é só aos arquivos que o próprio app cria (drive.file).

   O que vai para o Drive, na pasta escolhida:
   - notas/<título> (<id>).md  texto de cada nota (título, pasta, datas e o texto digitado)
   - pdf/<título> (<id>).pdf   cada nota em PDF, com a escrita à mão, os PDFs e as imagens
   - backups/notas-backup-AAAA-MM-DD.notas   backup completo (o mesmo do botão Backup), um por dia;
                                              guarda os dos últimos 14 dias e um por semana até 4 meses
   - apagadas/   notas excluídas para sempre no app (nada é apagado do Drive)
   - _indice.json  lista das notas, com os nomes dos arquivos
   Quando: até 2 minutos depois de uma mudança, ao fechar a nota e ao sair do app. Sem internet, espera e envia depois.

   O Google só deixa um site guardar o acesso por cerca de 1 hora. Quando vence, o app pede de novo no próximo toque
   fora da área de escrita (a janela do Google aparece e some sozinha). Se não der, mostra "Reconectar" no Backup. */
(()=>{
const A=window.NotasApp;
if(!A||(window.claude&&claude.use))return; // dentro do Claude o app já sincroniza pela conta Claude

// Registro do app no Google (passo único do dono). Não são senhas: o Google só aceita estes valores vindos de airtonfa.github.io.
const GOOGLE={clientId:'',apiKey:''};
const G=Object.assign({},GOOGLE,window.NOTAS_GOOGLE||{});
const configured=()=>!!G.clientId;
const appId=()=>(String(G.clientId).match(/^(\d+)-/)||[])[1]||'';

const CFG='notas-drive2',PEND='notas-drive-pend',ST='notas-drive-st',TOK='notas-drive-tok',BAKPREF='notas-tab-lastbak';
const ROOT='Notas (backup automático)',FOLDER='application/vnd.google-apps.folder';
const ld=(k,d)=>{try{return JSON.parse(localStorage.getItem(k)||'null')||d}catch(e){return d}};
const sv=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
let cfg=ld(CFG,{}),pend=ld(PEND,{md:{},pdf:{},del:{}}),st=ld(ST,{pdf:{},missing:{}}),tok=ld(TOK,null);
['md','pdf','del'].forEach(k=>{if(!pend[k]||typeof pend[k]!=='object'||Array.isArray(pend[k]))pend[k]={}});
if(!st.missing)st.missing={};if(!st.pdf)st.pdf={};
if(!cfg.ids||typeof cfg.ids!=='object')cfg.ids={};
const saveCfg=()=>sv(CFG,cfg),savePend=()=>sv(PEND,pend),saveSt=()=>sv(ST,st);
const on=()=>!!(configured()&&cfg.on&&cfg.folder&&cfg.folder.id);
const $=s=>document.getElementById(s);
const err=(code,msg)=>Object.assign(new Error(msg||code),{code});

/* ---------- acesso do Google (Google Identity Services) ---------- */
const loaded={};
function loadScript(src){
  if(!loaded[src])loaded[src]=new Promise((res,rej)=>{const s=document.createElement('script');s.src=src;s.async=true;s.onload=res;s.onerror=()=>{delete loaded[src];rej(err('rede','script'))};document.head.appendChild(s)});
  return loaded[src];
}
const tokOk=()=>!!(tok&&tok.access&&tok.exp-60000>Date.now());
let client=null,waiting=null;
async function askToken(first){
  if(!navigator.onLine)throw err('offline');
  await loadScript('https://accounts.google.com/gsi/client');
  if(!client)client=google.accounts.oauth2.initTokenClient({client_id:G.clientId,scope:'https://www.googleapis.com/auth/drive.file',
    callback:r=>{const w=waiting;waiting=null;if(!w)return;
      if(r&&r.access_token){tok={access:r.access_token,exp:Date.now()+(+r.expires_in||3600)*1000};sv(TOK,tok);w.res(tok)}
      else w.rej(err('auth',r&&r.error||'negado'))},
    error_callback:e=>{const w=waiting;waiting=null;if(w)w.rej(err('auth',e&&e.type||'fechado'))}});
  return new Promise((res,rej)=>{
    if(waiting)waiting.rej(err('auth','substituído'));
    waiting={res,rej};
    const o={prompt:first?'select_account':''};if(cfg.email&&!first)o.login_hint=cfg.email;
    client.requestAccessToken(o);
  });
}
// sem toque da pessoa não dá para abrir a janela do Google: marca e espera o próximo toque
async function token(){
  if(tokOk())return tok.access;
  if(!cfg.needAuth){cfg.needAuth=true;saveCfg()}
  throw err('auth','precisa renovar');
}
let lastTry=0;
async function renew(){
  lastTry=Date.now();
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
// subpasta dentro da pasta escolhida; o id fica guardado, então renomear no Drive não quebra nada
async function sub(name){
  if(!name)return cfg.folder.id;
  const k='dir:'+name;let id=cfg.ids[k];
  if(id){try{const m=await meta(id);if(m.trashed)id=null}catch(e){if(e.code==='404')id=null;else throw e}}
  if(!id){id=await makeFolder(name,cfg.folder.id);cfg.ids[k]=id;saveCfg()}
  return id;
}
// grava um arquivo por cima do mesmo (pelo id guardado) ou cria um novo
async function put(key,pasta,nome,tipo,body){
  const blob=body instanceof Blob?body:new Blob([body],{type:tipo});
  let id=cfg.ids[key];
  for(let i=0;i<2;i++){
    try{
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
      if(!id||r.id!==id){cfg.ids[key]=r.id;saveCfg()}
      return r.id;
    }catch(e){if(e.code==='404'&&id){delete cfg.ids[key];id=null;saveCfg();continue}throw e} // apagado no Drive: cria de novo
  }
}
// nota excluída para sempre: os arquivos vão para "apagadas"
async function moveAway(key,pasta){
  const id=cfg.ids[key];if(!id)return;
  try{await json(API+'files/'+id+'?addParents='+await sub('apagadas')+'&removeParents='+await sub(pasta)+'&fields=id',{method:'PATCH',headers:{'Content-Type':'application/json'},body:'{}'})}
  catch(e){if(e.code!=='404')throw e}
  delete cfg.ids[key];saveCfg();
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
const hasWork=()=>pendingCount()||Object.keys(pend.del).length||(on()&&dailyDue());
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
  busy=true;let more=false;
  try{
    await A.flushNow();
    const notes=A.notes();
    // excluídas para sempre
    const dels=Object.keys(pend.del).length;
    for(const id of Object.keys(pend.del)){await moveAway('md:'+id,'notas');await moveAway('pdf:'+id,'pdf');delete pend.del[id];delete st.pdf[id];savePend();saveSt()}
    // textos: as notas que mudaram e o índice
    Object.keys(pend.md).forEach(id=>{if(!notes[id])delete pend.md[id]});
    const ids=Object.keys(pend.md);
    for(const id of ids){
      const n=notes[id],u=n.updated;
      await put('md:'+id,'notas',baseName(n)+'.md','text/markdown',mdText(n));
      if(notes[id]===n&&n.updated===u){delete pend.md[id];savePend()}
    }
    if(ids.length||dels||!cfg.indexAt)await sendIndex();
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
        await put('pdf:'+pid,'pdf',baseName(n)+'.pdf','application/pdf',new Blob([bytes],{type:'application/pdf'}));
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
addEventListener('notas:apagou',e=>{const id=e.detail;if(!id)return;delete pend.md[id];delete pend.pdf[id];pend.del[id]=1;savePend();soon(5000)});
addEventListener('notas:fechou',()=>soon(3000));
document.addEventListener('visibilitychange',()=>{if(document.hidden)soon(0);else soon(5000)});
addEventListener('online',()=>soon(2000));
addEventListener('offline',()=>render());
setInterval(()=>{if(hasWork())soon(0)},10*60000);
if(on()){soon(8000);loadScript('https://accounts.google.com/gsi/client').catch(()=>{})} // já carregado, para a janela do Google abrir no próximo toque
// acesso vencido: renova no próximo toque de dedo fora da área de escrita (nunca com a caneta, nunca no meio da escrita)
const WRITING='.page,#sheetw,#ed,canvas,.tink';
document.addEventListener('pointerup',e=>{
  if(!on()||tokOk()||e.pointerType==='pen'||!navigator.onLine)return;
  if(e.target&&e.target.closest&&e.target.closest(WRITING+',#drv,#bak'))return;
  if(!hasWork()||Date.now()-lastTry<10*60000)return;
  renew().then(()=>soon(300),()=>render());
},true);

/* ---------- tela ---------- */
const BTN='border:1px solid var(--line);border-radius:10px;min-height:40px;padding:0 12px;font-weight:600';
function msgErr(e){
  if(!e)return '';
  if(e.code==='rede')return 'Não consegui falar com o Google. Vou tentar de novo.';
  return 'Erro ao enviar: '+String(e.msg||'').slice(0,140);
}
function info(){
  if(!configured())return 'Ainda não disponível neste app.';
  if(!on())return 'Desligada. As notas ficam só neste tablet, a não ser que você salve um backup.';
  const p=pendingCount(),parts=[];
  parts.push('Pasta: '+(cfg.folder.name||ROOT)+(cfg.email?' ('+cfg.email+')':'')+'.');
  parts.push(cfg.ok?'Último envio: '+dt(cfg.ok)+'.':'Ainda não enviou nada.');
  if(p)parts.push(p===1?'1 nota esperando para ir.':p+' notas esperando para ir.');
  if(!navigator.onLine)parts.push('Sem internet agora: envia quando a conexão voltar.');
  else if(!tokOk()&&cfg.needAuth&&hasWork())parts.push('O acesso ao Drive venceu: toque em Reconectar.');
  if(cfg.err&&(!cfg.ok||cfg.err.at>cfg.ok))parts.push(msgErr(cfg.err));
  const miss=Object.keys(st.missing).filter(id=>A.notes()[id]).length;
  if(miss)parts.push(miss===1?'1 nota ficou sem PDF porque um arquivo dela não está neste tablet.':miss+' notas ficaram sem PDF porque arquivos delas não estão neste tablet.');
  return parts.join(' ');
}
function render(){
  const i=$('drvInfo');if(!i)return;
  i.textContent=info();
  const ok=configured();
  $('drvSet').hidden=!ok||on();
  $('drvRe').hidden=!on()||tokOk()||!cfg.needAuth;
  $('drvNow').hidden=!on();$('drvPick').hidden=!on();$('drvOff').hidden=!on();
  const a=$('drvOpen');a.hidden=!on();if(on())a.href='https://drive.google.com/drive/folders/'+encodeURIComponent(cfg.folder.id);
}

// escolher a pasta (Google Picker); sem a chave do Picker, usa a pasta padrão
async function pickFolder(){
  if(!G.apiKey)return null;
  await loadScript('https://apis.google.com/js/api.js');
  await new Promise((res,rej)=>gapi.load('picker',{callback:res,onerror:()=>rej(err('rede','picker'))}));
  return new Promise(res=>{
    const P=google.picker;
    const view=new P.DocsView(P.ViewId.FOLDERS).setIncludeFolders(true).setSelectFolderEnabled(true).setMimeTypes(FOLDER).setParent('root');
    const b=new P.PickerBuilder().setTitle('Escolha a pasta do backup').addView(view).setOAuthToken(tok.access).setDeveloperKey(G.apiKey).setLocale('pt-BR')
      .setCallback(d=>{const a=d[P.Response.ACTION];if(a===P.Action.PICKED){const f=d[P.Response.DOCUMENTS][0];res({id:f[P.Document.ID],name:f[P.Document.NAME]})}else if(a===P.Action.CANCEL)res(false)});
    if(appId())b.setAppId(appId());
    b.build().setVisible(true);
  });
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
    Object.keys(cfg.ids).forEach(k=>{if(k!=='raiz')delete cfg.ids[k]});
    Object.values(A.notes()).forEach(n=>{pend.md[n.id]=1;if(pdfWorth(n))pend.pdf[n.id]=1});cfg.daily=null;cfg.indexAt=0;st.pdf={};savePend();saveSt();
  }
  saveCfg();render();soon(500);
  A.toast('Cópia no Drive ligada, na pasta '+f.name+'. Enviando as notas…');
}
const failMsg=e=>e&&e.code==='offline'?'Sem internet agora. Tente de novo com a conexão ligada.'
  :e&&e.code==='auth'?'O Google não deu acesso. Tente de novo.':'Não consegui falar com o Google. Tente de novo.';
async function connect(){
  const t=await askToken(true);
  try{ // o e-mail da conta só para mostrar qual conta está ligada
    const u=await json(API+'about?fields=user(emailAddress)');cfg.email=u.user&&u.user.emailAddress||'';saveCfg()
  }catch(e){}
  let f=null;
  try{f=await pickFolder()}catch(e){f=null}
  if(f===false){render();return} // fechou sem escolher
  await useFolder(f);
  return t;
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
  $('drvSet').onclick=e=>busyBtn(e.currentTarget,connect);
  $('drvRe').onclick=e=>busyBtn(e.currentTarget,async()=>{await renew();A.toast('Drive reconectado');soon(300)});
  $('drvPick').onclick=e=>busyBtn(e.currentTarget,async()=>{if(!tokOk())await renew();const f=await pickFolder();if(f)await useFolder(f);else if(f===null)A.toast('Não consegui abrir a escolha de pasta')});
  $('drvNow').onclick=e=>busyBtn(e.currentTarget,async()=>{if(!navigator.onLine){A.toast('Sem internet agora');return}
    if(!tokOk())await renew();A.toast('Enviando para o Drive…');soon(0)});
  $('drvOff').onclick=async()=>{if(await A.ask('Desconectar do Google Drive?','O que já está no Drive continua lá. As notas novas ficam só neste tablet.',false,'Desconectar',true)){
    cfg.on=false;cfg.needAuth=false;saveCfg();
    try{if(tok&&window.google&&google.accounts)google.accounts.oauth2.revoke(tok.access,()=>{})}catch(e){}
    tok=null;sv(TOK,null);render()}};
  // o diálogo de backup mostra a situação do Drive sempre que abre
  new MutationObserver(()=>{if(!$('bak').hidden)render()}).observe($('bak'),{attributes:true,attributeFilter:['hidden']});
  render();
}
build();

// aviso se faz tempo que não consegue enviar
if(on()&&cfg.ok&&Date.now()-cfg.ok>2*864e5&&hasWork()&&ld('notas-drive-warn',0)!==day()){
  sv('notas-drive-warn',day());setTimeout(()=>A.toast(cfg.needAuth?'O acesso ao Drive venceu. Toque em qualquer lugar fora da folha ou veja em Backup.':'Faz alguns dias que não consigo gravar no Drive. Veja em Backup.'),4000)}

// para testes
window.NotasDrive={run,soon,html2md,mdText,indexText,pend:()=>pend,cfg:()=>cfg,st:()=>st,dailyDue,baseName,tokOk,prune,expire:()=>{if(tok)tok.exp=0}};
})();
