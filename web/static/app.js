const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token=localStorage.getItem('si_token')||'', me=null, cache={};
const NAV=[['inicio','Inicio'],['escanear','Escanear'],['equipos','Equipos'],['existencias','Existencias'],['conteo','Conteo'],['movimientos','Movimientos'],['incidencias','Incidencias'],['catalogo','Catálogo'],['usuarios','Usuarios'],['auditoria','Auditoría']];
async function api(path,opt={}){const r=await fetch(path,{...opt,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opt.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'No se pudo completar');return d}
function queue(){return JSON.parse(localStorage.getItem('si_queue')||'[]')} function setQueue(q){localStorage.setItem('si_queue',JSON.stringify(q));const el=$('#queue'); if(el) el.textContent=q.length?`Pendientes offline: ${q.length}`:''}
async function syncQueue(){if(!navigator.onLine||!token)return;let q=queue(),rest=[];for(const item of q){try{await api('/api/scan',{method:'POST',body:JSON.stringify(item)})}catch(e){rest.push(item)}}setQueue(rest);if(q.length&&!rest.length)alert('Escaneos offline sincronizados')}
window.addEventListener('online',syncQueue);
$('#login-form').onsubmit=async e=>{e.preventDefault();try{const d=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:$('#email').value,password:$('#password').value,mfa:$('#mfa').value})}).then(async r=>{const x=await r.json();if(!r.ok)throw new Error(x.error);return x});token=d.token;me=d.user;localStorage.setItem('si_token',token);show()}catch(x){$('#login-error').textContent=x.message}};
$('#logout').onclick=()=>{token='';localStorage.removeItem('si_token');location.reload()};
function show(){$('#login').hidden=true;$('#shell').hidden=false;$('#nav').innerHTML=NAV.map(([k,v])=>`<button data-v="${k}">${v}</button>`).join('');document.querySelectorAll('#nav button').forEach(b=>b.onclick=()=>go(b.dataset.v));setQueue(queue());syncQueue();go('inicio')}
let stopScan=async()=>{};
async function go(v){try{await stopScan()}catch{};stopScan=async()=>{};document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('active',b.dataset.v===v));$('#title').textContent=NAV.find(x=>x[0]===v)[1];try{await VIEWS[v]()}catch(e){$('#view').innerHTML=`<div class="card">${esc(e.message)}</div>`}}
function table(rows,cols){if(!rows.length)return '<div class="card empty">Sin datos todavía. Crea el primero con el formulario.</div>';return `<div class="tablewrap"><table><thead><tr>${cols.map(c=>`<th>${c[1]}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${cols.map(c=>`<td data-label="${c[1]}">${esc(r[c[0]]??'')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`}
const money=c=>'$'+(Number(c||0)/100).toLocaleString('es-MX',{minimumFractionDigits:2});
const uid=()=>{const c=globalThis.crypto;return (c&&c.randomUUID)?c.randomUUID():String(Date.now())+Math.random().toString(16).slice(2)};

function loadScriptOnce(src){
  return new Promise((ok,bad)=>{if([...document.scripts].some(x=>x.src&&x.src.includes('html5-qrcode')))return ok();const sc=document.createElement('script');sc.src=src;sc.onload=ok;sc.onerror=()=>bad(new Error('No se pudo cargar lector'));document.head.appendChild(sc)});
}
function createScanner({readerId,videoId,msgId,onCode,zoomInId,zoomOutId}){
  let stream=null,timer=null,h5=null,last='',lastAt=0;
  const msg=(t)=>{const el=$(msgId); if(el) el.textContent=t;};
  const emit=(val)=>{if(!val)return;const v=String(val).trim();if(!v)return;const now=Date.now(); if(v===last && now-lastAt<1500) return; last=v; lastAt=now; onCode(v);};
  const stop=async()=>{clearInterval(timer);timer=null; if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;} const v=$(videoId); if(v){v.srcObject=null; v.style.display='none';} if(h5){try{await h5.stop(); await h5.clear();}catch(_){} h5=null;} };
  const applyFocus=async(track)=>{try{const caps=track.getCapabilities?.()||{}; const adv={}; if(caps.focusMode){ const modes=caps.focusMode; if(modes.includes('continuous')) adv.focusMode='continuous'; else if(modes.includes('auto')) adv.focusMode='auto'; } if(caps.focusDistance&&typeof caps.focusDistance.min==='number') adv.focusDistance=caps.focusDistance.min; if(Object.keys(adv).length) await track.applyConstraints({advanced:[adv]});}catch(_){} };
  const activeTrack=()=>{if(stream)return stream.getVideoTracks()[0]||null;const v=document.querySelector('#'+readerId+' video');return v&&v.srcObject?(v.srcObject.getVideoTracks()[0]||null):null};
  const setZoom=async(delta)=>{const t=activeTrack();if(!t)return msg('Primero abre la cámara.');const caps=t.getCapabilities?.()||{};if(!caps.zoom)return msg('Este iPhone no ofrece zoom de cámara: mantén 15-25 cm, buena luz o imprime el código más grande.');const min=caps.zoom.min??1,max=caps.zoom.max??1,step=caps.zoom.step??0.2;const s=t.getSettings?.()||{};const base=typeof s.zoom==='number'?s.zoom:min;const z=Math.max(min,Math.min(max,+(base+delta*step).toFixed(2)));try{await t.applyConstraints({advanced:[{zoom:z}]});msg('Zoom x'+z.toFixed(1)+'. Mantén 15-25 cm y buena luz.');}catch(e){msg('Zoom no disponible: '+(e.message||e))}};
  const start=async()=>{await stop(); const formats=['qr_code','code_128','code_39','code_93','ean_13','ean_8','upc_a','upc_e','itf','codabar','data_matrix','pdf417'];
    // 1) BarcodeDetector nativo
    try{
      if('BarcodeDetector' in window){
        const supported=await (window.BarcodeDetector.getSupportedFormats?window.BarcodeDetector.getSupportedFormats():formats);
        const use=formats.filter(f=>supported.includes(f));
        const det=new window.BarcodeDetector({formats:use.length?use:undefined});
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080}},audio:false});
        const v=$(videoId); v.style.display='block'; v.setAttribute('playsinline',''); v.muted=true; v.srcObject=stream; await v.play();
        const track=stream.getVideoTracks()[0]; await applyFocus(track);
        // toque para reenfocar (iOS)
        v.onclick=async()=>{try{const c=track.getCapabilities?.()||{}; if(c.focusMode&&(c.focusMode.includes('auto')||c.focusMode.includes('continuous'))) await track.applyConstraints({advanced:[{focusMode:c.focusMode.includes('continuous')?'continuous':'auto'}]}); }catch(_){} };
        timer=setInterval(async()=>{try{const codes=await det.detect(v); if(codes&&codes[0]) emit(codes[0].rawValue||codes[0].rawValue);}catch(_){}},400);
        msg('Cámara activa. Si se ve borrosa al acercar, aleja a 15-25 cm, toca para enfocar o usa Zoom +.'); return;
      }
    }catch(_){/* fallback */}
    // 2) fallback html5-qrcode
    try{
      await loadScriptOnce('https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js');
      if(!window.Html5Qrcode) throw new Error('Lector no disponible');
      h5=new window.Html5Qrcode(readerId);
      const cams=await window.Html5Qrcode.getCameras();
      const camId=(cams&&cams.length?(cams.find(c=>/back|rear|environment/i.test(c.label))||cams[cams.length-1]).id:null);
      if(!camId) throw new Error('No se encontró cámara');
      await h5.start({deviceId:{exact:camId}},{fps:10,qrbox:(vw,vh)=>{const m=Math.floor(Math.min(vw,vh)*0.7); return {width:Math.min(320,m),height:Math.min(220,Math.floor(m*0.7))};},aspectRatio:1.0,videoConstraints:{deviceId:{exact:camId},width:{ideal:1920},height:{ideal:1080},advanced:[{focusMode:'continuous'}]}},(txt)=>emit(txt),()=>{});
      try{ const v=document.querySelector('#'+readerId+' video'); if(v){ v.style.width='100%'; v.style.borderRadius='12px'; v.onclick=()=>{}; } }catch(_){}
      msg('Cámara activa. Si se ve borrosa al acercar, aleja a 15-25 cm o usa Zoom +.');
    }catch(e){ msg('No se pudo abrir lector ('+(e.message||e)+'). Usa HTTPS/localhost y permiso de cámara, o escribe el código.'); }
  };
  if(zoomInId){const b=$(zoomInId);if(b)b.onclick=()=>setZoom(1)}
  if(zoomOutId){const b=$(zoomOutId);if(b)b.onclick=()=>setZoom(-1)}
  return {start,stop,setZoom};
}

const VIEWS={
async inicio(){const d=await api('/api/dashboard');$('#view').innerHTML=`<div class="grid">${[['Equipos',d.equipment],['Instalados',d.installed],['En almacén',d.warehouse],['En taller',d.repair],['Incidencias abiertas',d.open_incidents],['Bajo mínimo',d.below_min],['Valor libro',money(d.book_value_cents)]].map(x=>`<div class="card"><div>${x[0]}</div><div class="metric">${x[1]}</div></div>`).join('')}</div>`},

async escanear(){const sites=await api('/api/sites');cache.sites=sites;$('#view').innerHTML=`<div class="card"><div id="reader" style="width:100%;max-width:520px"></div><video id="cam" playsinline muted style="display:none;width:100%;max-width:520px;border-radius:12px;background:#111"></video><div class="toolbar"><button type="button" id="startcam">Abrir cámara</button><button type="button" class="secondary" id="stopcam">Detener</button><button type="button" class="secondary" id="zoomout">Zoom -</button><button type="button" class="secondary" id="zoomin">Zoom +</button></div><form id="scanform"><label>Código QR o barras<input id="code" required placeholder="Escanea o escribe"></label><label>Estado destino<select id="status"><option>IN_WAREHOUSE</option><option>INSTALLED</option><option>IN_REPAIR</option></select></label><label>Sede<select id="site">${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><button>Registrar escaneo</button></form><p id="scanmsg">Soporta QR, Code128, Code39, EAN-13/8, UPC-A/E, ITF, Codabar, DataMatrix (según navegador/dispositivo). También puedes teclear.</p></div>`;
  const scanner=createScanner({readerId:'reader',videoId:'cam',msgId:'#scanmsg',zoomInId:'#zoomin',zoomOutId:'#zoomout',onCode:(val)=>{ $('#code').value=val; const m=$('#scanmsg'); if(m) m.textContent='Leído: '+val; }});
  stopScan=scanner.stop; $('#startcam').onclick=scanner.start; $('#stopcam').onclick=scanner.stop;
  $('#scanform').onsubmit=async e=>{e.preventDefault();const code=$('#code').value.trim(); if(!code){$('#scanmsg').textContent='Escribe o escanea un código.';return;} const item={code,status:$('#status').value,site_id:$('#site').value,client_event_id:uid()}; try{const d=await api('/api/scan',{method:'POST',body:JSON.stringify(item)}); $('#scanmsg').textContent=d.duplicate?'Ya estaba registrado, no se duplicó.':d.out_of_radius?'Registrado fuera de radio, queda marcado.':'Escaneo registrado.'; $('#code').value=''; $('#code').focus(); }catch(err){ if(!navigator.onLine){const q=queue(); q.push(item); setQueue(q); $('#scanmsg').textContent='Sin conexión: quedó en cola offline.';} else $('#scanmsg').textContent=err.message; }}; 
},

async equipos(){const [rows,products,sites]=await Promise.all([api('/api/equipment'),api('/api/products'),api('/api/sites')]);
$('#view').innerHTML=`<div class="toolbar"><label>Importar CSV<input type="file" id="csv" accept=".csv"></label><button id="validate" class="secondary">Validar CSV</button><button id="confirm">Confirmar importación</button><a class="btn secondary" href="/api/equipment/template.csv">Plantilla</a><button id="export" class="secondary">Exportar CSV</button></div><p id="importmsg"></p>
<div class="card"><h2>Escanear código (QR / barras)</h2><div id="eq-reader" style="width:100%;max-width:420px"></div><video id="eq-cam" playsinline muted style="display:none;width:100%;max-width:420px;border-radius:12px;background:#111"></video><div class="toolbar"><label>Destino del escaneo<select id="scan-target"><option value="code">Código equipo</option><option value="serial">Serie</option><option value="sku">Modelo (SKU)</option></select></label><button type="button" id="eq-startcam">Abrir cámara</button><button type="button" class="secondary" id="eq-stopcam">Detener</button><button type="button" class="secondary" id="eq-zoomout">Zoom -</button><button type="button" class="secondary" id="eq-zoomin">Zoom +</button><button type="button" class="secondary" id="eq-gencode">Generar código</button></div><p id="eq-scanmsg">Escanea QR o código de barras (Code128/EAN/UPC/Code39/ITF/DataMatrix). Si a ≤15 cm sale borroso, aleja a 15-25 cm o usa Zoom +; si no hay etiqueta, usa "Generar código" o escribe manualmente.</p></div>
<form id="new" class="card"><h2>Nuevo equipo</h2><label>Código<input name="code" id="eq-code" required placeholder="Escanea, genera o escribe"></label><label>Serie<input name="serial" id="eq-serial" placeholder="Escanea o escribe (opcional)"></label><label>Modelo<select name="product_id" id="eq-product">${products.map(p=>`<option value="${p.id}" data-sku="${esc(p.sku)}">${esc(p.sku)} · ${esc(p.name)}</option>`).join('')}</select></label><label>Sede<select name="site_id">${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><label>Estado<select name="status"><option>IN_WAREHOUSE</option><option>INSTALLED</option><option>IN_REPAIR</option></select></label><label>Cliente<input name="client_name"></label><button>Crear equipo</button></form><br>${table(rows,[['code','Código'],['serial','Serie'],['product_name','Modelo'],['site_name','Sede'],['sublocation_name','Sububicación'],['status','Estado'],['client_name','Cliente']])}`;
  const scanner=createScanner({readerId:'eq-reader',videoId:'eq-cam',msgId:'#eq-scanmsg',zoomInId:'#eq-zoomin',zoomOutId:'#eq-zoomout',onCode:(val)=>{
    const target=$('#scan-target').value;
    if(target==='sku'){
      const sel=$('#eq-product');
      const opt=[...sel.options].find(o=>(o.dataset.sku||'').toLowerCase()===val.toLowerCase() || o.textContent.toLowerCase().includes(val.toLowerCase()));
      if(opt){ sel.value=opt.value; $('#eq-scanmsg').textContent='Modelo seleccionado por SKU/código: '+val; }
      else { $('#eq-scanmsg').textContent='Leído ('+val+') pero no coincide con SKU de modelos. Elige el modelo manualmente.'; }
      return;
    }
    const el=target==='serial'?$('#eq-serial'):$('#eq-code');
    el.value=val; $('#eq-scanmsg').textContent='Leído ('+(target==='serial'?'serie':'código')+'): '+val; el.focus();
  }});
  stopScan=scanner.stop; $('#eq-startcam').onclick=scanner.start; $('#eq-stopcam').onclick=scanner.stop;
  $('#eq-gencode').onclick=()=>{const v='EQ-'+Date.now().toString(36).toUpperCase(); $('#eq-code').value=v; $('#eq-scanmsg').textContent='Código generado: '+v; $('#eq-code').focus();};
  $('#new').onsubmit=async e=>{e.preventDefault();try{const fd=Object.fromEntries(new FormData(e.target)); fd.code=(fd.code||'').trim(); fd.serial=(fd.serial||'').trim(); if(!fd.code){$('#importmsg').textContent='El código es obligatorio (escanea, genera o escribe).'; return;} await api('/api/equipment',{method:'POST',body:JSON.stringify(fd)}); go('equipos'); }catch(err){$('#importmsg').textContent=err.message;}};
  const upload=async confirm=>{const f=$('#csv').files[0];if(!f)return alert('Elige el CSV');const fd=new FormData();fd.append('file',f);const r=await fetch('/api/equipment/import?confirm='+confirm,{method:'POST',headers:{Authorization:'Bearer '+token},body:fd});const d=await r.json();$('#importmsg').textContent=`Correctos: ${d.ok}. Errores: ${(d.errors||[]).join(' | ')||'ninguno'}`;if(confirm&&d.ok)go('equipos')};
  $('#validate').onclick=()=>upload(false); $('#confirm').onclick=()=>upload(true);
  $('#export').onclick=async()=>{const r=await fetch('/api/equipment/export.csv',{headers:{Authorization:'Bearer '+token}});const a=document.createElement('a');a.href=URL.createObjectURL(await r.blob());a.download='equipos.csv';a.click()};
},

async existencias(){const rows=await api('/api/stock');$('#view').innerHTML=table(rows.map(r=>({...r,book:money(r.book_value_cents)})),[['site','Sede'],['sublocation','Sububicación'],['status','Estado'],['qty','Cantidad'],['book','Valor libro']])},

async conteo(){const [sites,counts]=await Promise.all([api('/api/sites'),api('/api/counts')]);$('#view').innerHTML=`<form id="newcount" class="card"><h2>Nuevo conteo ciego</h2><label>Sede<select name="site_id">${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><label>Modo<select name="mode"><option>MANUAL</option><option>SCAN</option></select></label><button>Crear conteo</button></form><br>${table(counts,[['site_name','Sede'],['mode','Modo'],['status','Estado'],['lines','Líneas'],['differences','Diferencias']])}<div class="card"><h2>Registrar línea</h2><label>ID conteo<input id="cid"></label><label>Código equipo<input id="ccode"></label><label>Cantidad contada<input id="cq" type="number" value="1"></label><div class="toolbar"><button id="cline">Guardar línea</button><button id="cclose" class="secondary">Cerrar conteo</button></div><p>Si hay diferencias, solo administración puede cerrar.</p></div>`;
  $('#newcount').onsubmit=async e=>{e.preventDefault();try{const d=await api('/api/counts',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});$('#cid').value=d.id;alert('Conteo creado');go('conteo')}catch(err){alert(err.message)}};
  $('#cline').onclick=async()=>{const cid=$('#cid').value.trim();if(!cid){alert('Primero crea/indica un conteo');return;}try{await api(`/api/counts/${cid}/lines`,{method:'POST',body:JSON.stringify({code:$('#ccode').value.trim(),counted:Number($('#cq').value)})});$('#ccode').value='';alert('Línea guardada sin mostrar esperado')}catch(err){alert(err.message)}};
  $('#cclose').onclick=async()=>{const cid=$('#cid').value.trim();if(!cid){alert('Indica ID de conteo');return;}try{const d=await api(`/api/counts/${cid}/close`,{method:'POST',body:'{}'});alert('Cerrado. Diferencias: '+d.differences);go('conteo')}catch(e){alert(e.message)}};
},

async movimientos(){const rows=await api('/api/movements');$('#view').innerHTML=table(rows,[['created_at','Fecha'],['code','Equipo'],['type','Tipo'],['from_status','Antes'],['to_status','Después'],['out_of_radius','Fuera de radio'],['user_email','Usuario']])},

async incidencias(){const [rows,eq]=await Promise.all([api('/api/incidents'),api('/api/equipment')]);$('#view').innerHTML=`<form id="newinc" class="card"><h2>Nueva incidencia</h2><label>Equipo<select name="equipment_id">${eq.map(e=>`<option value="${e.id}">${esc(e.code)}</option>`).join('')}</select></label><label>Título<input name="title" required></label><label>Severidad<select name="severity"><option>BAJA</option><option>MEDIA</option><option>ALTA</option><option>CRITICA</option></select></label><label>Descripción<textarea name="description"></textarea></label><button>Crear incidencia</button></form><br>${table(rows,[['equipment_code','Equipo'],['title','Título'],['severity','Severidad'],['status','Estado'],['sla_due_at','Vence SLA'],['destination','Destino']])}<div class="card"><h2>Cerrar incidencia</h2><label>ID<input id="iid"></label><label>Destino<select id="idest"><option>TALLER</option><option>REPARADO</option><option>BAJA</option></select></label><button id="iclose">Cerrar con destino</button></div>`;
  $('#newinc').onsubmit=async e=>{e.preventDefault();await api('/api/incidents',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});go('incidencias')};
  $('#iclose').onclick=async()=>{const id=$('#iid').value.trim();if(!id){alert('Indica ID de incidencia');return;}try{await api(`/api/incidents/${id}/close`,{method:'POST',body:JSON.stringify({destination:$('#idest').value})});go('incidencias')}catch(e){alert(e.message)}};
},

async catalogo(){const [sites,subs,products]=await Promise.all([api('/api/sites'),api('/api/sublocations'),api('/api/products')]);$('#view').innerHTML=`<div class="grid"><form id="site" class="card"><h2>Sede</h2><label>Nombre<input name="name" required></label><label>Ciudad<input name="city"></label><button>Crear sede</button></form><form id="sub" class="card"><h2>Sububicación</h2><label>Sede<select name="site_id">${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><label>Nombre<input name="name" required></label><button>Crear sububicación</button></form><form id="prod" class="card"><h2>Modelo</h2><label>SKU<input name="sku" required></label><label>Nombre<input name="name" required></label><label>Mínimo<input name="min_stock" type="number" value="0"></label><button>Crear modelo</button></form></div><h2>Sedes</h2>${table(sites,[['name','Sede'],['city','Ciudad']])}<h2>Sububicaciones</h2>${table(subs,[['site_name','Sede'],['name','Sububicación']])}<h2>Modelos</h2>${table(products,[['sku','SKU'],['name','Modelo'],['min_stock','Mínimo']])}`;
  for(const [id,path] of [['site','/api/sites'],['sub','/api/sublocations'],['prod','/api/products']])$('#'+id).onsubmit=async e=>{e.preventDefault();const o=Object.fromEntries(new FormData(e.target));if(o.min_stock)o.min_stock=Number(o.min_stock);await api(path,{method:'POST',body:JSON.stringify(o)});go('catalogo')};
},

async usuarios(){const rows=await api('/api/users');$('#view').innerHTML=`<form id="newuser" class="card"><h2>Nuevo usuario</h2><label>Nombre<input name="name" required></label><label>Correo<input name="email" type="email" required></label><label>Contraseña<input name="password" type="password" required minlength="10"></label><label>Rol<select name="role"><option>ADMIN</option><option>OPERADOR</option><option>TECNICO</option><option>LECTURA</option></select></label><button>Crear usuario</button></form><div class="card"><h2>Mi MFA</h2><button id="enroll">Generar secreto MFA</button><p id="secret"></p><label>Código<input id="mfcode"></label><button id="verify" class="secondary">Activar MFA</button></div><br>${table(rows,[['name','Nombre'],['email','Correo'],['role','Rol'],['active','Activo'],['mfa_enabled','MFA']])}`;
  $('#newuser').onsubmit=async e=>{e.preventDefault();await api('/api/users',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});go('usuarios')};
  $('#enroll').onclick=async()=>{const d=await api('/api/mfa/enroll',{method:'POST',body:'{}'});$('#secret').textContent='Secreto para tu app autenticadora: '+d.secret};
  $('#verify').onclick=async()=>{await api('/api/mfa/verify',{method:'POST',body:JSON.stringify({code:$('#mfcode').value})});alert('MFA activado')};
},

async auditoria(){const rows=await api('/api/audit');$('#view').innerHTML=table(rows,[['created_at','Fecha'],['user_email','Usuario'],['action','Acción'],['detail','Detalle'],['ip','IP']])}
};

if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js');
if(token)api('/api/me').then(u=>{me=u;show()}).catch(()=>{token='';localStorage.removeItem('si_token')});
