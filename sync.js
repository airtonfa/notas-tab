/* Notas — a mesma nota em vários aparelhos (botão Compartilhar).
   A nota compartilhada fica num arquivo na conta Google da pessoa (pasta "Notas (compartilhadas)" no Meu Drive),
   usando o mesmo acesso do backup (o app só enxerga os arquivos que ele mesmo cria). Cada aparelho:
   - guarda a última versão combinada da nota (a "base") e, a cada mudança, anota o que mudou com um carimbo de tempo;
   - a cada ~2 s, com a nota aberta, olha se o arquivo mudou; se mudou, baixa, junta com o que tem e mostra;
   - envia o que tiver de novo (o arquivo vai compactado).
   Juntar nunca perde traço: cada traço tem um id; traço novo entra, traço apagado sai, dos dois lados.
   Campos simples (título, papel, pasta…) ficam com a mudança mais recente. O texto digitado é juntado por
   parágrafo (o que cada aparelho mudou entra; se os dois mudaram o mesmo parágrafo, ficam os dois).
   Sem internet, tudo fica guardado e é juntado quando a conexão voltar.
   PDFs e imagens vão uma vez só para o Drive, e o outro aparelho baixa quando precisar.
   Pensado para várias pessoas depois: nada aqui depende de ser a mesma conta, além do acesso ao arquivo. */
(function(){
'use strict';

/* ================= parte pura: juntar versões (também roda nos testes, sem tela) ================= */
const C=(()=>{
  const DEL='\u0000del';                    // marca de campo apagado
  const J=v=>JSON.stringify(v===undefined?DEL:v);
  const cp=v=>v===undefined?DEL:JSON.parse(JSON.stringify(v));
  const out=v=>v===DEL?undefined:(v&&typeof v==='object'?JSON.parse(JSON.stringify(v)):v);
  const mx=(a,b)=>(a||'')>(b||'')?(a||''):(b||'');
  const mn=(a,b)=>!a?b:!b?a:(a<b?a:b);
  const NOTE_SKIP=new Set(['id','v','updated','pages','srcs','tt','txt']); // txt sai do html; updated é de cada aparelho
  const PAGE_SKIP=new Set(['id','ink','objs']);
  const rid=p=>p+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
  // Relógio: carimbos "tttttttttt~aparelho" que só crescem e se comparam como texto.
  // Se outro aparelho estiver adiantado, este passa a carimbar depois dele (assim "mais recente" faz sentido).
  function clock(dev,start){
    let last=start||0;
    return {dev,
      tick(){last=Math.max(Date.now(),last+1);return last.toString(36).padStart(10,'0')+'~'+dev},
      see(st){if(!st)return;const t=parseInt(String(st).slice(0,10),36);if(t>last)last=t},
      get last(){return last}};
  }
  const empty=id=>({app:'notas-sync',v:1,id,f:{},pg:{},ord:null,ink:{},ob:{},src:{},bl:{},who:{},mx:''});
  const clone=d=>typeof structuredClone==='function'?structuredClone(d):JSON.parse(JSON.stringify(d));
  const live=e=>!!e&&(!e.d||e.a>e.d);
  function pageAlive(d,pid){
    const e=d.pg[pid];if(!e)return false;if(live(e))return true;
    // página apagada num aparelho enquanto o outro escrevia nela: o que foi escrito depois traz a página de volta
    const ik=d.ink[pid];if(ik)for(const k in ik){const s=ik[k];if(live(s)&&s.a>e.d)return true}
    const ob=d.ob[pid];if(ob)for(const k in ob){const o=ob[k];if(live(o)&&(o.a>e.d||o.u[0]>e.d))return true}
    return false;
  }
  function order(d){
    const alive=Object.keys(d.pg).filter(p=>pageAlive(d,p)),set=new Set(alive),res=[],inR=new Set();
    if(d.ord)for(const p of d.ord[1])if(set.has(p)&&!inR.has(p)){res.push(p);inR.add(p)}
    alive.filter(p=>!inR.has(p)).sort((a,b)=>{const x=d.pg[a].o||'',y=d.pg[b].o||'';return x<y?-1:x>y?1:a<b?-1:1}).forEach(p=>res.push(p));
    return res;
  }
  const byO=(m)=>Object.keys(m).filter(k=>live(m[k])).sort((a,b)=>{const x=m[a].o,y=m[b].o;return x<y?-1:x>y?1:a<b?-1:a>b?1:0});
  function sameStroke(c,s){
    const a=c.p,b=s.p;if(!a||!b||a.length!==b.length)return false;
    for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
    const ks=new Set([...Object.keys(c),...Object.keys(s)]);
    for(const k of ks){if(k==='id'||k==='p')continue;if(J(c[k])!==J(s[k]))return false}
    return true;
  }
  function strokeBody(s){const o={};for(const k in s)if(k!=='id')o[k]=k==='p'?s.p.slice():cp(s[k]);return o}
  // o que mudou nos traços de uma página (ou do título escrito à mão, chave '_tt')
  function inkDiff(d,key,arr,T,ids){
    const m=d.ink[key]||(d.ink[key]={}),seen=new Set();let newIds=false;
    for(const s of arr||[]){
      if(!s||!Array.isArray(s.p))continue;
      if(!s.id||seen.has(s.id)||ids.has(s.id)&&!m[s.id]){s.id=rid('k');newIds=true} // traço sem id, ou colado com o id do original
      let e=m[s.id];
      if(e&&sameStroke(e.s,s)){if(!live(e))e.a=T()}            // desfazer trouxe de volta
      else if(e){const o=e.o;if(live(e))e.d=T();s.id=rid('k');newIds=true;m[s.id]={o,a:T(),d:'',s:strokeBody(s)}} // mudou (laço): novo id, mesma posição na pilha
      else{const t=T();m[s.id]={o:t,a:t,d:'',s:strokeBody(s)}}
      seen.add(s.id);ids.add(s.id);
    }
    for(const k in m)if(!seen.has(k)&&live(m[k]))m[k].d=T();
    return newIds;
  }
  function objDiff(d,pid,arr,T){
    const m=d.ob[pid]||(d.ob[pid]={}),seen=new Set();
    for(const o of arr||[]){
      if(!o||!o.id||seen.has(o.id))continue;seen.add(o.id);
      const body={};for(const k in o)if(k!=='id')body[k]=cp(o[k]);
      let e=m[o.id];
      if(!e){const t=T();m[o.id]={o:t,a:t,d:'',u:[t,body]};continue}
      if(!live(e))e.a=T();
      if(J(e.u[1])!==J(body))e.u=[T(),body];
    }
    for(const k in m)if(!seen.has(k)&&live(m[k]))m[k].d=T();
  }
  function regDiff(reg,obj,skip,T){ // campos simples: grava só o que mudou
    const ks=new Set([...Object.keys(obj||{}),...Object.keys(reg)]);
    for(const k of ks){if(skip&&skip.has(k))continue;const v=obj?obj[k]:undefined,r=reg[k];
      if(!r){if(v!==undefined)reg[k]=[T(),cp(v)];continue}
      if(J(r[1])!==J(v))reg[k]=[T(),cp(v)]}
  }
  /* commit: compara a nota deste aparelho com a base e devolve a base nova, com carimbo só no que mudou.
     Pode dar id aos traços da nota (newIds=true: a nota precisa ser gravada). */
  function commit(base,n,clk,who){
    const d=clone(base||empty(n.id));let ch=false;const T=()=>{ch=true;return clk.tick()};let newIds=false;const ids=new Set();
    regDiff(d.f,n,NOTE_SKIP,T);
    regDiff(d.src,n.srcs||{},null,T);
    const localIds=(n.pages||[]).map(p=>p.id),had=new Set(order(d));
    for(const p of n.pages||[]){
      let e=d.pg[p.id];
      if(!e){const t=T();e=d.pg[p.id]={o:t,a:t,d:'',f:{}}}
      else if(!pageAlive(d,p.id))e.a=T();
      regDiff(e.f,p,PAGE_SKIP,T);
      if(inkDiff(d,p.id,p.ink,T,ids))newIds=true;
      objDiff(d,p.id,p.objs,T);
    }
    const mine=new Set(localIds);
    for(const p of had)if(!mine.has(p)){d.pg[p].d=T()}
    const ord=order(d);
    if(ord.length!==localIds.length||ord.some((p,i)=>p!==localIds[i]))d.ord=[T(),localIds.slice()];
    if(inkDiff(d,'_tt',n.tt&&n.tt.ink||[],T,ids))newIds=true;
    if(ch){if(who)d.who[clk.dev]=[clk.tick(),who];d.mx=mx(d.mx,clk.tick())}
    return {doc:ch?d:(base||d),ch,newIds};
  }
  const lww=(a,b)=>!a?b:!b?a:(a[0]>=b[0]?a:b);
  function mergeReg(A,B){const o={};for(const k in A)o[k]=A[k];for(const k in B)o[k]=lww(o[k],B[k]);return o}
  function mergeEnt(a,b,withU){if(!a)return b;if(!b)return a;const e={o:mn(a.o,b.o),a:mx(a.a,b.a),d:mx(a.d,b.d)};
    if(withU==='u')e.u=lww(a.u,b.u);else if(withU==='f')e.f=mergeReg(a.f||{},b.f||{});else e.s=a.s||b.s;return e}
  function mergeMap(A,B,kind){const o={};for(const k in A)o[k]=A[k];for(const k in B)o[k]=mergeEnt(o[k],B[k],kind);return o}
  function mergeMap2(A,B,kind){const o={};for(const k in A)o[k]=A[k];for(const k in B)o[k]=o[k]?mergeMap(o[k],B[k],kind):B[k];return o}
  /* merge: junta duas versões. Mesmo resultado em qualquer ordem, quantas vezes for (por isso os aparelhos sempre chegam na mesma nota). */
  function merge(a,b){
    if(!a)return clone(b);if(!b)return clone(a);
    return clone({app:'notas-sync',v:1,id:a.id||b.id,f:mergeReg(a.f,b.f),src:mergeReg(a.src||{},b.src||{}),bl:mergeReg(a.bl||{},b.bl||{}),
      who:mergeReg(a.who||{},b.who||{}),pg:mergeMap(a.pg,b.pg,'f'),ord:lww(a.ord,b.ord),
      ink:mergeMap2(a.ink,b.ink,'s'),ob:mergeMap2(a.ob||{},b.ob||{},'u'),mx:mx(a.mx,b.mx)});
  }
  // a já tem tudo o que b tem? (se não, é preciso enviar)
  function dominates(a,b){
    if(!b)return true;if(!a)return false;
    const reg=(A,B)=>{for(const k in B){if(!A[k]||A[k][0]<B[k][0])return false}return true};
    const ent=(x,y,kind)=>{if(!x)return false;if(x.a<y.a||(x.d||'')<(y.d||'')||(y.o&&x.o>y.o))return false;
      if(kind==='f')return reg(x.f||{},y.f||{});if(kind==='u')return !!x.u&&x.u[0]>=y.u[0];return true};
    if(!reg(a.f,b.f)||!reg(a.src||{},b.src||{})||!reg(a.bl||{},b.bl||{})||!reg(a.who||{},b.who||{}))return false;
    if(b.ord&&(!a.ord||a.ord[0]<b.ord[0]))return false;
    for(const k in b.pg)if(!ent(a.pg[k],b.pg[k],'f'))return false;
    for(const p in b.ink){const A=a.ink[p]||{},B=b.ink[p];for(const k in B)if(!ent(A[k],B[k],'s'))return false}
    for(const p in b.ob||{}){const A=(a.ob||{})[p]||{},B=b.ob[p];for(const k in B)if(!ent(A[k],B[k],'u'))return false}
    return true;
  }
  // a nota como o app usa (sem updated/txt, que cada aparelho calcula)
  function materialize(d){
    const f={};for(const k in d.f)f[k]=out(d.f[k][1]);
    const srcs={};for(const k in d.src||{}){const v=out(d.src[k][1]);if(v!==undefined)srcs[k]=v}
    const strokes=key=>{const m=d.ink[key]||{};return byO(m).map(k=>Object.assign({id:k},out(m[k].s)))};
    const pages=order(d).map(pid=>{const e=d.pg[pid],p={id:pid};
      for(const k in e.f){const v=out(e.f[k][1]);if(v!==undefined)p[k]=v}
      p.ink=strokes(pid);
      const om=(d.ob||{})[pid]||{},objs=byO(om).map(k=>Object.assign({id:k},out(om[k].u[1])));
      if(Object.keys(om).length)p.objs=objs;
      return p});
    const bl={};for(const k in d.bl||{})bl[k]=d.bl[k][1];
    const who={};for(const k in d.who||{})who[k]={at:d.who[k][0],name:d.who[k][1]};
    return {id:d.id,f,srcs,pages,tt:{ink:strokes('_tt')},bl,who};
  }
  /* ---- texto digitado: junta por parágrafo (merge de três versões: a comum, a minha e a do outro) ---- */
  const BLK=/(<\/(?:div|p|li|h[1-6]|ul|ol|blockquote|pre)>|<br\s*\/?>)/i;
  function blocks(h){const parts=String(h||'').split(BLK),out=[];let cur='';
    for(let i=0;i<parts.length;i++){cur+=parts[i];if(i%2===1){out.push(cur);cur=''}}
    if(cur)out.push(cur);return out}
  function lcs(a,b){
    const n=a.length,m=b.length;if(n*m>4e6)return null;
    const W=m+1,t=new Int32Array((n+1)*W);
    for(let i=n-1;i>=0;i--)for(let j=m-1;j>=0;j--)t[i*W+j]=a[i]===b[j]?t[(i+1)*W+j+1]+1:Math.max(t[(i+1)*W+j],t[i*W+j+1]);
    const pr=new Map();let i=0,j=0;
    while(i<n&&j<m){if(a[i]===b[j]){pr.set(i,j);i++;j++}else if(t[(i+1)*W+j]>=t[i*W+j+1])i++;else j++}
    return pr;
  }
  function merge3(o,a,b){
    if(a===b||b===o)return a;if(a===o)return b;
    const O=blocks(o),A=blocks(a),B=blocks(b),ma=lcs(O,A),mb=lcs(O,B);if(!ma||!mb)return null;
    const eq=(x,y)=>x.length===y.length&&x.every((v,i)=>v===y[i]);
    const res=[];let io=0,ia=0,ib=0;
    const anchors=[];for(let i=0;i<O.length;i++)if(ma.has(i)&&mb.has(i))anchors.push(i);anchors.push(-1);
    for(const i of anchors){
      const end=i<0,ja=end?A.length:ma.get(i),jb=end?B.length:mb.get(i);
      if(ja<ia||jb<ib)continue; // (não acontece com LCS, mas por segurança)
      const Oc=O.slice(io,end?O.length:i),Ac=A.slice(ia,ja),Bc=B.slice(ib,jb);
      if(eq(Ac,Oc))res.push(...Bc);else if(eq(Bc,Oc)||eq(Ac,Bc))res.push(...Ac);
      else{ // os dois mexeram no mesmo trecho: fica o que cada um escreveu; sai o que um dos dois apagou
        Ac.forEach(x=>{if(!(Oc.includes(x)&&!Bc.includes(x)))res.push(x)});
        Bc.forEach(x=>{if(!Ac.includes(x)&&!Oc.includes(x))res.push(x)})}
      if(!end)res.push(O[i]);
      io=end?O.length:i+1;ia=ja+1;ib=jb+1;
    }
    return res.join('');
  }
  /* integrate: junta a versão do Drive com a deste aparelho. anc = o texto que os dois tinham da última vez que combinaram.
     Se os dois mudaram o texto digitado, o resultado tem as duas mudanças (com um carimbo novo). */
  function integrate(base,remote,anc,clk){
    const m=merge(base,remote);
    const bh=base&&base.f.html,rh=remote&&remote.f.html;
    if(bh&&rh&&bh[0]!==rh[0]&&typeof anc==='string'){
      const A=out(bh[1])||'',B=out(rh[1])||'';
      if(A!==anc&&B!==anc&&A!==B){const x=merge3(anc,A,B);if(x!=null&&x!==out(m.f.html[1])){m.f.html=[clk.tick(),x];m.mx=mx(m.mx,m.f.html[0])}}
    }
    return m;
  }
  const htmlOf=d=>d&&d.f.html?(out(d.f.html[1])||''):'';
  /* adopt: primeiro encontro deste aparelho com o arquivo, quando ele já tem a nota (por exemplo, trazida por backup).
     Junta sem duplicar: traço igual ao de lá fica com o id de lá; o que só existe aqui é acrescentado; o que foi
     apagado lá sai daqui também. Devolve a nota juntada (no formato de materialize) para o app mostrar; depois
     commit(remote, nota) grava o que só este aparelho tinha. */
  function adopt(remote,n){
    const U=materialize(remote),rp=new Map(U.pages.map(p=>[p.id,p]));
    const sig=s=>J(strokeBody(s));
    const matchInk=(key,arr)=>{
      const m=remote.ink[key]||{},bySig=new Map(),used=new Set(),only=[];
      for(const k in m){const g=J(m[k].s);if(!bySig.has(g))bySig.set(g,[]);bySig.get(g).push(k)}
      for(const s of arr||[]){
        if(!s||!Array.isArray(s.p))continue;
        let id=null;
        if(s.id&&m[s.id]&&!used.has(s.id)&&sameStroke(m[s.id].s,s))id=s.id;
        else{const L=bySig.get(sig(s))||[];id=L.find(k=>!used.has(k))||null}
        if(id){used.add(id);s.id=id;continue}           // já está lá (vivo ou apagado lá)
        if(!s.id||m[s.id])s.id=rid('k');only.push(s);    // só existe aqui
      }
      return only;
    };
    let prev=null;
    for(const p of n.pages||[]){
      const only=matchInk(p.id,p.ink),r=rp.get(p.id);
      if(r){
        r.ink.push(...only.map(s=>JSON.parse(J(s))));
        const om=(remote.ob||{})[p.id]||{},lo=(p.objs||[]).filter(o=>o&&o.id&&!om[o.id]);
        if(lo.length)r.objs=(r.objs||[]).concat(lo.map(o=>JSON.parse(J(o))));
        prev=r;
      }else if(!remote.pg[p.id]||only.length){ // página só daqui (ou apagada lá, mas com escrita só daqui)
        const np={};for(const k in p)np[k]=k==='ink'?(remote.pg[p.id]?only:p.ink).map(s=>JSON.parse(J(s))):JSON.parse(J(p[k]));
        const i=prev?U.pages.indexOf(prev)+1:0;U.pages.splice(i,0,np);rp.set(p.id,np);prev=np;
      }
    }
    const tonly=matchInk('_tt',n.tt&&n.tt.ink);U.tt.ink.push(...tonly.map(s=>JSON.parse(J(s))));
    for(const k in n){if(NOTE_SKIP.has(k))continue;if(!(k in U.f)||U.f[k]===undefined&&n[k]!==undefined)U.f[k]=JSON.parse(J(n[k]))}
    const lh=n.html||'',rh=U.f.html||'';
    if(lh&&lh!==rh){const x=merge3('',rh,lh);if(x!=null)U.f.html=x}
    for(const k in n.srcs||{})if(!U.srcs[k])U.srcs[k]=JSON.parse(J(n.srcs[k]));
    return U;
  }
  return {adopt,clock,empty,commit,merge,dominates,materialize,integrate,merge3,blocks,htmlOf,order,pageAlive,DEL};
})();
if(typeof module==='object'&&module.exports){module.exports=C;return}
window.NotasCRDT=C;

/* ================= parte do app: Drive, tela ================= */
const A=window.NotasApp,D=window.NotasDrive,api=D&&D.api;
if(!A||!api||(window.claude&&claude.use))return;
const $=s=>document.getElementById(s);
const ld=(k,d)=>{try{return JSON.parse(localStorage.getItem(k)||'null')||d}catch(e){return d}};
const sv=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}};
const err=(code,msg)=>Object.assign(new Error(msg||code),{code});
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const FOLDER='application/vnd.google-apps.folder',ROOTNAME='Notas (compartilhadas)',REGK='notas-sync',REOPEN='notas-reabrir';
const IOS=document.documentElement.dataset.dev==='ipad';
// este aparelho: um id fixo e um nome para mostrar ("Última mudança: Computador")
let dev=ld('notas-dev',null);if(!dev||!dev.id){dev={id:Math.random().toString(36).slice(2,8),name:IOS?'iPad':/Android/i.test(navigator.userAgent)?'Tablet':'Computador'};sv('notas-dev',dev)}
let reg=ld(REGK,{});if(!reg.on||typeof reg.on!=='object')reg.on={};if(!reg.ign||typeof reg.ign!=='object')reg.ign={};
const saveReg=()=>{reg.clk=clk.last;sv(REGK,reg)};
const clk=C.clock(dev.id,reg.clk||0);
const shared=id=>!!reg.on[id];
const mem={},stat={};  // estado de cada nota compartilhada; situação para a tela
let lastOk=0,lastErr=null,authWanted=false;

/* ---------- guardado neste aparelho ---------- */
async function state(id){
  if(mem[id])return mem[id];
  const r=await A.kvGet('sy:'+id);
  return mem[id]||(mem[id]={base:r&&r.base||null,anc:r&&typeof r.anc==='string'?r.anc:null,dirty:r?!!r.dirty:true});
}
function saveState(id){const s=mem[id];if(s)A.kvPut('sy:'+id,{base:s.base,anc:s.anc,dirty:s.dirty})}
// grava o que mudou na nota como "a base" deste aparelho (sem esperar nada: nada acontece no meio)
function commitLocal(id,s){
  const n=A.notes()[id];if(!n)return false;
  if(s.base&&s.cu===n.updated)return false; // nada mudou desde a última vez (a nota aberta é conferida a cada 2 s)
  const r=C.commit(s.base,n,clk,dev.name);
  if(r.newIds)A.saveQuiet(id); // ids novos nos traços: grava a nota neste aparelho
  s.cu=n.updated;
  if(r.ch){s.base=r.doc;s.dirty=true;saveState(id)}
  return r.ch;
}

/* ---------- Drive ---------- */
const API=api.API;
async function gz(obj){
  const s=JSON.stringify(obj);
  if(typeof CompressionStream!=='function'||!Blob.prototype.stream)return new Blob([s],{type:'application/json'});
  try{return await new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).blob()}catch(e){return new Blob([s],{type:'application/json'})}
}
async function ungz(buf){
  const u=new Uint8Array(buf);
  if(u[0]===0x1f&&u[1]===0x8b){
    if(typeof DecompressionStream!=='function')throw err('gzip','sem descompactar');
    return JSON.parse(await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  }
  return JSON.parse(new TextDecoder().decode(u));
}
const q=s=>encodeURIComponent(s);
async function list(query,fields){
  let out=[],tok='';
  do{const r=await api.json(API+'files?q='+q(query)+'&fields='+q('nextPageToken,files('+fields+')')+'&pageSize=1000'+(tok?'&pageToken='+q(tok):''));out=out.concat(r.files||[]);tok=r.nextPageToken||''}while(tok);
  return out;
}
async function ensureRoot(){
  if(reg.root){try{const m=await api.json(API+'files/'+reg.root+'?fields=id,trashed');if(!m.trashed)return reg.root}catch(e){if(e.code!=='404')throw e}}
  const f=await list("appProperties has { key='notas' and value='sync-root' } and trashed=false",'id');
  if(f.length){f.sort((a,b)=>a.id<b.id?-1:1);reg.root=f[0].id;saveReg();return reg.root}
  const r=await api.json(API+'files?fields=id',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({name:ROOTNAME,mimeType:FOLDER,parents:['root'],appProperties:{notas:'sync-root'}})});
  reg.root=r.id;saveReg();return r.id;
}
const fileName=n=>((n&&n.title||'Sem título').replace(/[\\/:*?"<>|]+/g,' ').trim().slice(0,80)||'Sem título')+' ('+(n&&n.id)+').notas-sync';
const SYNCQ="appProperties has { key='notas' and value='sync' } and trashed=false";
const filesOf=async id=>(await list(SYNCQ+" and appProperties has { key='note' and value='"+String(id).replace(/'/g,'')+"' }",'id,version')).sort((a,b)=>a.id<b.id?-1:1);
async function download(file){const r=await api.call(API+'files/'+file+'?alt=media');return ungz(await r.arrayBuffer())}

/* ---------- juntar uma nota: baixa se mudou, junta, mostra, envia ---------- */
const locks={};
function syncNote(id){
  if(!reg.on[id])return Promise.resolve();
  if(locks[id]){locks[id].again=true;return locks[id].p}
  const L=locks[id]={again:false};
  L.p=(async()=>{try{let i=0;do{L.again=false;await once(id)}while(L.again&&++i<5);if(L.again)soon(id,800)}
    catch(e){fail(id,e)}finally{delete locks[id];render()}})();
  return L.p;
}
function fail(id,e){
  const c=e&&e.code;
  if(c==='auth'){stat[id]='auth';authWanted=true}
  else if(c==='rede'||!navigator.onLine){stat[id]='offline'}
  else{stat[id]='err';lastErr={at:Date.now(),msg:String(e&&e.message||e).slice(0,160)}}
}
const ready=()=>api.linked()&&api.tokOk()&&navigator.onLine;
async function once(id){
  const r=reg.on[id];if(!r)return;
  const s=await state(id),first=!s.base&&!!A.notes()[id]; // sem base guardada (primeira vez, ou o aparelho perdeu): junta sem duplicar
  if(first)r.ver='';
  if(!first)commitLocal(id,s); // primeiro encontro com o arquivo: junta sem duplicar (adopt), antes de carimbar
  if(!ready()){stat[id]=!api.linked()?'link':!navigator.onLine?'offline':'auth';if(stat[id]==='auth')authWanted=true;return}
  stat[id]='busy';
  let m;try{m=await api.json(API+'files/'+r.file+'?fields=id,version,trashed')}catch(e){if(e.code==='404'){await gone(id);return}throw e}
  if(m.trashed){await gone(id);return}
  if(String(m.version)!==String(r.ver)){
    const remote=await download(r.file);
    if(!remote||remote.app!=='notas-sync')throw err('formato','arquivo da nota não reconhecido');
    if(remote.v>1){stat[id]='new';return} // versão mais nova do app no outro aparelho: atualize este
    clk.see(remote.mx);
    if(!reg.on[id]||reg.on[id]!==r)return;
    let merged;
    if(first&&!s.base&&A.notes()[id]){
      if(!A.applyRemote(id,C.adopt(remote,A.notes()[id]),dev.id)){soon(id,500);stat[id]='busy';return}
      merged=C.commit(remote,A.notes()[id],clk,dev.name).doc;
    }else{
      commitLocal(id,s); // o que foi escrito enquanto baixava
      merged=C.integrate(s.base||C.empty(id),remote,s.anc,clk);
      if(!A.applyRemote(id,C.materialize(merged),dev.id)){soon(id,500);stat[id]='busy';return} // escrevendo agora: junta daqui a pouco
    }
    s.base=merged;s.dirty=s.dirty||!C.dominates(remote,merged);if(A.notes()[id])s.cu=A.notes()[id].updated;
    r.ver=String(m.version);if(!s.dirty)s.anc=C.htmlOf(merged);
    saveState(id);saveReg();fetchFiles(id);
  }
  if(s.dirty){
    await sendFiles(id,s);
    const snap=s.base||C.empty(id),n=A.notes()[id];
    const meta={name:fileName(n)};
    const res=await api.upload(r.file,meta,await gz(snap),'application/octet-stream','id,version');
    if(reg.on[id]!==r)return;
    r.ver=String(res.version);saveReg();
    if(s.base===snap){s.dirty=false;s.anc=C.htmlOf(snap)}
    saveState(id);
  }
  stat[id]='ok';lastOk=Date.now();lastErr=null;
}
// o arquivo sumiu do Drive (parou de ser compartilhada em outro aparelho, ou foi apagado lá)
async function gone(id){
  const r=reg.on[id];let other=[];
  try{other=(await filesOf(id)).filter(f=>!r||f.id!==r.file)}catch(e){}
  if(other.length){reg.on[id]={file:other[0].id,ver:''};mem[id]&&(mem[id].dirty=true);saveReg();soon(id,100);return} // há outro arquivo da mesma nota: usa ele
  delete reg.on[id];delete stat[id];saveReg();A.kvDel('sy:'+id);delete mem[id];
  const n=A.notes()[id];if(n)A.toast('“'+(n.title||'Sem título')+'” não está mais compartilhada. A cópia deste aparelho continua aqui.');
  A.refreshList();
}

/* ---------- PDFs e imagens: vão uma vez para o Drive; o outro aparelho baixa ---------- */
async function sendFiles(id,s){
  const n=A.notes()[id];if(!n||!s.base)return;
  for(const src of Object.values(n.srcs||{})){
    if(!src||!src.k||s.base.bl&&s.base.bl[src.k])continue;
    const bytes=await A.srcBytes(src);if(!bytes)continue; // também não está aqui: quem tem envia
    const root=await ensureRoot();
    const r=await api.upload(null,{name:(src.name||'arquivo')+' ('+src.k.replace(/[^\w-]/g,'')+')',parents:[root],appProperties:{notas:'sync-src',k:src.k,note:id}},
      new Blob([bytes],{type:src.type==='pdf'?'application/pdf':src.m||'application/octet-stream'}),src.type==='pdf'?'application/pdf':src.m||'application/octet-stream','id');
    s.base.bl=s.base.bl||{};s.base.bl[src.k]=[clk.tick(),r.id];s.base.mx=s.base.bl[src.k][0];s.dirty=true;saveState(id);
  }
}
const fetching={};
async function fetchFiles(id){
  const n=A.notes()[id],s=mem[id];if(!n||!s||!s.base)return;
  for(const src of Object.values(n.srcs||{})){
    const b=s.base.bl&&s.base.bl[src.k];if(!b||fetching[src.k])continue;
    if(await A.srcBytes(src))continue;
    fetching[src.k]=1;
    try{const r=await api.call(API+'files/'+b[1]+'?alt=media');const buf=await r.arrayBuffer();if(await A.storeSrc(src,buf))A.refreshFiles(id)}
    catch(e){if(e.code==='auth'){authWanted=true}}
    finally{delete fetching[src.k]}
  }
}

/* ---------- procurar notas compartilhadas por outros aparelhos ---------- */
let lastList=0,listing=null;
function listAll(){
  if(listing)return listing;
  listing=(async()=>{try{
    if(!ready())return;
    const fs=await list(SYNCQ,'id,version,appProperties');lastList=Date.now();
    const byNote={};fs.forEach(f=>{const id=f.appProperties&&f.appProperties.note;if(id)(byNote[id]=byNote[id]||[]).push(f)});
    for(const id in byNote){
      if(reg.ign[id])continue;
      const L=byNote[id].sort((a,b)=>a.id<b.id?-1:1),r=reg.on[id];
      if(!r){reg.on[id]={file:L[0].id,ver:''};saveReg();mem[id]&&(mem[id].dirty=true);await syncNote(id);if(A.notes()[id])arrived(id);continue}
      // dois arquivos da mesma nota (dois aparelhos compartilharam ao mesmo tempo): junta tudo no primeiro
      if(L.length>1&&r.file!==L[0].id&&L.some(f=>f.id===r.file)){
        try{const s=await state(id),other=await download(r.file);clk.see(other.mx);s.base=C.merge(s.base,other);s.dirty=true;saveState(id)
          await api.json(API+'files/'+r.file+'?fields=id',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({trashed:true})})}catch(e){}
        reg.on[id]={file:L[0].id,ver:''};saveReg();await syncNote(id);continue}
      const f=L.find(x=>x.id===r.file);
      if(f&&String(f.version)!==String(r.ver))syncNote(id);
    }
    // não apareceu na procura: confere o arquivo direto (a procura do Drive demora alguns segundos para ver arquivos novos)
    for(const id in reg.on){if(byNote[id])continue;const r=reg.on[id];
      try{const m=await api.json(API+'files/'+r.file+'?fields=id,trashed');if(m.trashed)await gone(id)}catch(e){if(e.code==='404')await gone(id);else throw e}}
    tryReopen();
  }catch(e){fail('_list',e)}finally{listing=null;render()}})();
  return listing;
}
function arrived(id){const n=A.notes()[id];if(n&&!reg.on[id].seen){reg.on[id].seen=1;saveReg();A.refreshList();if(A.curId()!==id)A.toast('Nota compartilhada chegou: “'+(n.title||'Sem título')+'”','Abrir',()=>A.open(id))}}

/* ---------- compartilhar / parar ---------- */
async function share(id){
  const n=A.notes()[id];if(!n)return;
  const ex=await filesOf(id);let file;
  if(ex.length)file=ex[0].id;
  else{
    const root=await ensureRoot(),s=await state(id);commitLocal(id,s);
    const r=await api.upload(null,{name:fileName(n),parents:[root],appProperties:{notas:'sync',note:id}},await gz(s.base||C.empty(id)),'application/octet-stream','id,version');
    file=r.id;reg.on[id]={file,ver:String(r.version),seen:1};delete reg.ign[id];s.dirty=true;saveState(id);saveReg();
    await syncNote(id);return;
  }
  reg.on[id]={file,ver:'',seen:1};delete reg.ign[id];saveReg();const s=await state(id);s.dirty=true;saveState(id);
  await syncNote(id);
}
async function unshare(id){
  const r=reg.on[id];if(!r)return;const s=mem[id]||await state(id);
  const files=[r.file,...Object.values(s.base&&s.base.bl||{}).map(b=>b[1])];
  for(const f of files){try{await api.json(API+'files/'+f+'?fields=id',{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({trashed:true})})}catch(e){if(e.code!=='404')throw e}}
  delete reg.on[id];delete stat[id];saveReg();A.kvDel('sy:'+id);delete mem[id];A.refreshList();
}
// excluída para sempre neste aparelho: deixa de receber (e não volta na próxima procura); continua nos outros
addEventListener('notas:apagou',e=>{const id=e.detail;if(!id||!reg.on[id])return;delete reg.on[id];reg.ign[id]=1;saveReg();A.kvDel('sy:'+id);delete mem[id];
  setTimeout(()=>A.toast('A nota saiu deste aparelho. Nos outros aparelhos ela continua.'),4700)});

/* ---------- quando juntar ---------- */
const timers={};
function soon(id,ms){clearTimeout(timers[id]);timers[id]=setTimeout(()=>{delete timers[id];syncNote(id)},ms)}
addEventListener('notas:mudou',e=>{const id=e.detail;if(id&&reg.on[id]&&!A.applying())soon(id,700)});
addEventListener('notas:meta',e=>{const id=e.detail;if(id&&reg.on[id]&&!A.applying())soon(id,700)});
addEventListener('notas:fechou',e=>{const id=e.detail;if(id&&reg.on[id])soon(id,50)});
addEventListener('notas:google',()=>{authWanted=false;Object.keys(stat).forEach(k=>{if(stat[k]==='auth'||stat[k]==='link')stat[k]='busy'});lastList=0;tick(true)});
document.addEventListener('visibilitychange',()=>{if(document.hidden)Object.keys(reg.on).forEach(id=>{if(mem[id]&&(mem[id].dirty||timers[id]))syncNote(id)});else{lastList=0;tick(true)}});
addEventListener('online',()=>{lastList=0;tick(true)});
addEventListener('offline',render);
function tick(force){
  if(document.hidden||!navigator.onLine||!api.linked())return;
  if(!api.tokOk()){if(Object.keys(reg.on).length||wantOpen)authWanted=true;render();return}
  const c=A.curId();if(c&&reg.on[c])syncNote(c);             // a nota aberta: a cada 2 s
  if(force||Date.now()-lastList>20000)listAll();              // as outras (e as novas de outros aparelhos): a cada 20 s
}
setInterval(tick,2000);
setTimeout(()=>tick(true),1200);

/* ---------- link para abrir a nota no outro aparelho: …/notas-tab/#nota=<id> ---------- */
let wantOpen=null;
(function(){const m=/^#nota=([\w-]{1,80})$/.exec(location.hash||'');if(!m)return;wantOpen=m[1];
  try{history.replaceState(history.state,'',location.pathname+location.search)}catch(e){}})();
function tryReopen(){
  const r=ld(REOPEN,null),id=wantOpen||(r&&Date.now()-r.at<15*60000?r.id:null);if(!id)return false;
  if(A.notes()[id]){wantOpen=null;sv(REOPEN,null);if(A.curId()!==id)A.open(id);return true}
  return false;
}
setTimeout(()=>{
  if(!wantOpen)return;
  if(tryReopen())return;
  sv(REOPEN,{id:wantOpen,at:Date.now()});
  if(!api.linked())openDlg(null,true);
  else if(!api.tokOk())openDlg(null,true);
  else listAll().then(()=>{if(wantOpen&&!A.notes()[wantOpen]){A.toast('Essa nota ainda não chegou a este aparelho. Confira se é a mesma conta Google do outro aparelho.');wantOpen=null;sv(REOPEN,null)}});
},900);

/* ---------- tela ---------- */
const linkOf=id=>new URL('./',location.href).href+'#nota='+id;
const ago=t=>{const s=Math.round((Date.now()-t)/1000);return s<10?'agora':s<60?'há '+s+' s':s<3600?'há '+Math.round(s/60)+' min':new Date(t).toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})};
const stampMs=st=>parseInt(String(st).slice(0,10),36);
function statusText(id){
  const st=stat[id],s=mem[id];
  if(!api.linked())return 'Conecte a sua conta Google para continuar juntando as mudanças.';
  if(st==='new')return 'O outro aparelho tem uma versão mais nova do app. Feche e abra o app aqui para atualizar.';
  if(!navigator.onLine||st==='offline')return 'Sem internet agora. O que você fizer fica guardado e vai quando a conexão voltar.';
  if(!api.tokOk()||st==='auth')return 'O acesso ao Google venceu. Toque em Reconectar para voltar a juntar.';
  if(st==='err')return 'Não consegui falar com o Google'+(lastErr?' ('+lastErr.msg+')':'')+'. Vou tentar de novo.';
  if(s&&s.dirty||st==='busy')return 'Enviando as mudanças…';
  return 'Em dia'+(lastOk?' · conferido '+ago(lastOk):'')+'.';
}
function whoText(id){
  const s=mem[id];if(!s||!s.base||!s.base.who)return '';
  const L=Object.entries(s.base.who).filter(([k])=>k!==dev.id).map(([k,v])=>({name:v[1],at:stampMs(v[0])})).sort((a,b)=>b.at-a.at);
  return L.length?'Última mudança em outro aparelho: '+L[0].name+', '+ago(L[0].at)+'.':'';
}
function dot(id){const st=stat[id],s=mem[id];
  if(!api.linked()||!api.tokOk()||st==='auth'||st==='err'||st==='new')return 'bad';
  if(!navigator.onLine||st==='offline'||s&&s.dirty||st==='busy')return 'wait';return 'ok'}
function render(){
  const c=A.curId(),b=$('shareBtn');
  if(b){const on=c&&shared(c);b.classList.toggle('on',!!on);b.dataset.st=on?dot(c):'';b.title=on?'Compartilhada entre aparelhos: '+statusText(c):'Compartilhar: abrir esta nota em outro aparelho'}
  const sb=$('syBar');if(sb){const on=!!(c&&shared(c));sb.hidden=!on;sb.dataset.st=on?dot(c):'';if(on)sb.title='Nota compartilhada: '+statusText(c)}
  const re=$('syRe');if(re)re.hidden=!(c&&shared(c)&&api.linked()&&!api.tokOk()&&navigator.onLine);
  const d=$('shDlg');if(d&&!d.hidden)fillDlg();
  syncLine();bakBox();
}
function syncLine(){
  const s=$('sync');if(!s)return;const n=Object.keys(reg.on).length;
  let x=$('shSync');if(!x){x=document.createElement('span');x.id='shSync';s.appendChild(x)}
  if(!n){x.textContent='';return}
  const bad=Object.keys(reg.on).some(id=>dot(id)==='bad');
  x.textContent='· '+n+(n===1?' compartilhada':' compartilhadas')+(bad?(api.linked()&&!api.tokOk()?' (reconectar)':' (com problema)'):'');
}
function bakBox(){
  const box=$('drvBox');if(!box)return;let d=$('shBak');
  if(!d){d=document.createElement('div');d.id='shBak';d.style.cssText='border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:0 0 12px;font-size:14px;line-height:1.4';
    box.after(d);d.addEventListener('click',e=>{if(e.target.id==='shBakGo')connectGoogle(e.target)})}
  const n=Object.keys(reg.on).length;
  const h='<b>Notas compartilhadas entre aparelhos</b><p style="margin:4px 0 8px;font-size:14px">'+
    (!api.linked()?'Para abrir aqui as notas compartilhadas dos seus outros aparelhos, conecte a mesma conta Google deles.':
     !api.tokOk()?'O acesso ao Google venceu.':
     n?n+(n===1?' nota compartilhada':' notas compartilhadas')+' neste aparelho. Toque em Compartilhar numa nota para ver a situação.':'Nenhuma ainda. Abra uma nota e toque em Compartilhar.')+'</p>'+
    (!api.linked()||!api.tokOk()?'<button id="shBakGo" style="border:1px solid var(--ink);border-radius:10px;min-height:40px;padding:0 12px;font-weight:600;background:var(--ink);color:var(--bg)">'+(!api.linked()?'Conectar ao Google':'Reconectar')+'</button>':'');
  if(d._h!==h){d._h=h;d.innerHTML=h} // só redesenha se mudou (um toque no botão não se perde)
}
// toque da pessoa: conecta (ou reconecta) a conta. No tablet o app vai até a página do Google e volta para a mesma nota.
async function connectGoogle(btn){
  if(btn)btn.disabled=true;
  try{
    const id=A.curId()||wantOpen;if(id)sv(REOPEN,{id,at:Date.now()});
    if(!api.linked())await api.link();else await api.renew();
    api.event();
  }catch(e){A.toast(e&&e.code==='offline'?'Sem internet agora.':'O Google não deu acesso. Tente de novo.')}
  finally{if(btn)btn.disabled=false;render()}
}

/* ---------- janela Compartilhar ---------- */
let dlgId=null,dlgRecv=false;
function build(){
  if($('shDlg'))return;
  const st=document.createElement('style');
  st.textContent=`#shareBtn{position:relative}#shareBtn.on{color:var(--acc)}#shareBtn.on::after{content:"";position:absolute;right:6px;top:6px;width:8px;height:8px;border-radius:50%;background:#2fa36b}
#shareBtn[data-st=wait]::after{background:#e0a000}#shareBtn[data-st=bad]::after{background:#c8333a}
#syBar{color:var(--acc)}#syBar::after{content:"";position:absolute;right:5px;top:5px;width:8px;height:8px;border-radius:50%;background:#2fa36b}#syBar[hidden]{display:none}
#syBar[data-st=wait]::after{background:#e0a000}#syBar[data-st=bad]::after{background:#c8333a}
#syRe{min-height:34px;padding:0 10px;border-radius:99px;background:#c8333a;color:#fff;font-weight:600;font-size:13px}
#shDlg .box{max-width:460px}#shDlg .st{font-size:14px;color:var(--mut);margin:-4px 0 10px}#shDlg .lnk{display:flex;gap:6px;margin:8px 0}
#shDlg .lnk input{flex:1;min-width:0;border:1px solid var(--line);border-radius:10px;padding:0 10px;min-height:40px;background:var(--bg);font-size:14px;color:var(--ink)}
#shDlg .b{border:1px solid var(--line);border-radius:10px;min-height:40px;padding:0 12px;font-weight:600}
#shDlg .b.pri{background:var(--ink);color:var(--bg);border-color:var(--ink)}#shDlg .b.bad{color:#c8333a}
#shDlg .qr{display:grid;place-items:center;margin:6px 0}#shDlg .qr svg{width:170px;height:170px;background:#fff;border-radius:8px}
#shDlg small{display:block;color:var(--mut);font-size:13px;line-height:1.4;margin-top:8px}
.shico{display:inline-flex;vertical-align:-2px;margin-right:4px}.shico svg{width:14px;height:14px}`;
  document.head.appendChild(st);
  const d=document.createElement('div');d.className='dlg';d.id='shDlg';d.hidden=true;
  d.innerHTML='<div class="box"><h3 id="shT">Compartilhar</h3><div id="shB"></div><div class="row" style="margin-top:12px"><button id="shX">Fechar</button></div></div>';
  document.body.appendChild(d);
  $('shX').onclick=()=>{d.hidden=true;dlgRecv=false};
  d.addEventListener('click',e=>{if(e.target===d){d.hidden=true;dlgRecv=false}});
  $('shB').addEventListener('click',onDlgClick);
}
function openDlg(id,recv){build();dlgKey='';api.preload(); // no computador a janela do Google abre no toque seguinte, sem ser bloqueada
dlgId=id;dlgRecv=!!recv;$('shDlg').hidden=false;fillDlg();if(id&&shared(id))syncNote(id)}
let qrP=null;
function loadQr(){return qrP||(qrP=new Promise((res,rej)=>{if(window.qrcode)return res(window.qrcode);const s=document.createElement('script');s.src='qrcode.js';s.onload=()=>res(window.qrcode);s.onerror=()=>{qrP=null;rej()};document.head.appendChild(s)}))}
let dlgKey='';
function fillDlg(){
  const B=$('shB');if(!B)return;const id=dlgId,n=id&&A.notes()[id];let h='';
  // a mesma situação de antes: só atualiza a linha do estado (sem redesenhar os botões nem o QR)
  const key=[id,dlgRecv,!!n,api.linked(),api.tokOk(),id&&shared(id)].join('|'),st=$('shSt');
  if(key===dlgKey&&B.childElementCount){if(st){const w=whoText(id);st.innerHTML=esc(statusText(id))+(w?'<br>'+esc(w):'')}return}
  dlgKey=key;
  const gbtn=(t)=>'<button class="b pri" data-a="google">'+t+'</button>';
  if(dlgRecv&&!n){
    $('shT').textContent='Abrir nota de outro aparelho';
    h='<p>Esta nota está compartilhada num aparelho seu. Para abrir aqui, conecte a <b>mesma conta Google</b> que está ligada no outro aparelho.</p>'+
      (!api.linked()?gbtn('Conectar ao Google'):!api.tokOk()?gbtn('Reconectar'):'<p class="st">Procurando a nota…</p>');
    B.innerHTML=h;return;
  }
  if(!n){$('shDlg').hidden=true;return}
  $('shT').textContent='Compartilhar “'+(n.title||'Sem título')+'”';
  if(!api.linked()){
    h='<p>Use esta nota ao mesmo tempo em outro aparelho (por exemplo, no computador e no tablet): o que você escrever num aparece no outro em poucos segundos.</p>'+
      '<p>O app guarda a nota na sua conta Google, numa pasta “'+ROOTNAME+'”. Use a mesma conta nos dois aparelhos.</p>'+gbtn('Conectar ao Google');
  }else if(!shared(id)){
    h='<p>Use esta nota ao mesmo tempo em outro aparelho (por exemplo, no computador e no tablet). O que você escrever num aparece no outro em poucos segundos, e o que for feito sem internet é juntado depois, sem perder nada.</p>'+
      '<p class="st">Conta: '+esc(api.email()||'Google')+'</p>'+
      (api.tokOk()?'<button class="b pri" data-a="share">Compartilhar entre os meus aparelhos</button>':gbtn('Reconectar'));
  }else{
    const w=whoText(id);
    h='<p class="st" id="shSt">'+esc(statusText(id))+(w?'<br>'+esc(w):'')+'</p>'+
      '<p>No outro aparelho, abra o Notas com a mesma conta Google ('+esc(api.email()||'a sua conta')+'): a nota aparece sozinha. Ou abra este link lá:</p>'+
      '<div class="lnk"><input id="shL" readonly value="'+esc(linkOf(id))+'"><button class="b" data-a="copy">Copiar</button>'+(navigator.share?'<button class="b" data-a="send">Enviar</button>':'')+'</div>'+
      '<div class="qr" id="shQ"></div>'+
      (api.linked()&&!api.tokOk()?gbtn('Reconectar'):'')+
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px"><button class="b bad" data-a="stop">Parar de compartilhar</button></div>'+
      '<small>Por enquanto, entre os aparelhos com a sua conta Google. Cada aparelho guarda a sua cópia: se um ficar sem internet, ele continua funcionando e junta tudo quando voltar.</small>';
  }
  B.innerHTML=h;
  if(id&&shared(id)){const Q=$('shQ');loadQr().then(qr=>{if(!Q.isConnected)return;const x=qr(0,'M');x.addData(linkOf(id));x.make();Q.innerHTML=x.createSvgTag({cellSize:4,margin:2,scalable:true})+'<small style="text-align:center">Aponte a câmera do outro aparelho para abrir</small>'}).catch(()=>{})}
}
async function onDlgClick(e){
  const b=e.target.closest('button[data-a]');if(!b)return;const a=b.dataset.a,id=dlgId;
  if(a==='google')return connectGoogle(b);
  if(a==='copy'){try{await navigator.clipboard.writeText(linkOf(id));A.toast('Link copiado')}catch(x){const i=$('shL');i.select();A.toast('Selecione e copie o link')}return}
  if(a==='send'){try{await navigator.share({title:(A.notes()[id]||{}).title||'Nota',url:linkOf(id)})}catch(x){}return}
  if(a==='share'){b.disabled=true;b.textContent='Compartilhando…';
    try{await share(id);A.toast('Nota compartilhada. Abra o Notas no outro aparelho com a mesma conta Google.')}
    catch(x){fail(id,x);A.toast(x&&x.code==='auth'?'O acesso ao Google venceu. Toque em Reconectar.':'Não consegui compartilhar agora. Tente de novo.')}
    finally{fillDlg();render();A.refreshList()}return}
  if(a==='stop'){
    if(!await A.ask('Parar de compartilhar?','A nota continua neste aparelho e nos outros, mas eles deixam de se atualizar. O arquivo da nota vai para a lixeira do seu Google Drive.',false,'Parar',true))return;
    if(!ready()){A.toast('Precisa de internet e da conta conectada para parar de compartilhar');return}
    try{await unshare(id);A.toast('A nota não é mais compartilhada')}catch(x){A.toast('Não consegui agora. Tente de novo.')}finally{fillDlg();render()}
  }
}
function placeBtn(){
  if($('shareBtn'))return;const exp=$('expBtn');if(!exp)return;
  const b=document.createElement('button');b.id='shareBtn';b.setAttribute('aria-label','Compartilhar');b.title='Compartilhar: abrir esta nota em outro aparelho';
  b.innerHTML='<svg class="i" viewBox="0 -960 960 960"><path d="M720-80q-50 0-85-35t-35-85q0-7 1-14.5t3-13.5L322-392q-17 15-38 23.5t-44 8.5q-50 0-85-35t-35-85q0-50 35-85t85-35q23 0 44 8.5t38 23.5l282-164q-2-6-3-13.5t-1-14.5q0-50 35-85t85-35q50 0 85 35t35 85q0 50-35 85t-85 35q-23 0-44-8.5T638-672L356-508q2 6 3 13.5t1 14.5q0 7-1 14.5t-3 13.5l282 164q17-15 38-23.5t44-8.5q50 0 85 35t35 85q0 50-35 85t-85 35Zm0-640q17 0 28.5-11.5T760-760q0-17-11.5-28.5T720-800q-17 0-28.5 11.5T680-760q0 17 11.5 28.5T720-720ZM240-440q17 0 28.5-11.5T280-480q0-17-11.5-28.5T240-520q-17 0-28.5 11.5T200-480q0 17 11.5 28.5T240-440Zm480 280q17 0 28.5-11.5T760-200q0-17-11.5-28.5T720-240q-17 0-28.5 11.5T680-200q0 17 11.5 28.5T720-160Z"/></svg>';
  b.onclick=()=>{const c=A.curId();if(c)openDlg(c)};
  exp.before(b);
  const re=document.createElement('button');re.id='syRe';re.hidden=true;re.textContent='Reconectar';re.title='O acesso ao Google venceu: toque para voltar a juntar esta nota com os outros aparelhos';
  re.onclick=()=>connectGoogle(re);b.before(re);
  // no modo caneta (tela cheia) a barra de cima some: a situação fica também na barra de ferramentas, só nas notas compartilhadas
  const lk=$('lockBtn');if(lk){const x=document.createElement('button');x.id='syBar';x.hidden=true;x.setAttribute('aria-label','Nota compartilhada');
    x.innerHTML='<svg class="i"><use href="#i-share"/></svg>';x.onclick=()=>{const c=A.curId();if(c)openDlg(c)};lk.after(x)}
}
placeBtn();build();render();
addEventListener('notas:aberta',()=>{render();const c=A.curId();if(c&&reg.on[c])syncNote(c)});

// para o app e para os testes
window.NotasSync={isShared:shared,wantsAuth:()=>Object.keys(reg.on).length>0||!!wantOpen,syncNote,listAll,share,unshare,reg:()=>reg,mem:()=>mem,stat:()=>stat,openDlg,tick,dev:()=>dev,render};
})();
