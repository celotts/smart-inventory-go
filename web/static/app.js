const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token=localStorage.getItem('si_token')||'', me=null, cache={};
const NAV=[['inicio','Inicio'],['escanear','Escanear'],['equipos','Equipos'],['existencias','Existencias'],['conteo','Conteo'],['movimientos','Movimientos'],['incidencias','Incidencias'],['catalogo','Catálogo'],['usuarios','Usuarios'],['auditoria','Auditoría']];
async function api(path,opt={}){const r=await fetch(path,{...opt,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opt.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'No se pudo completar');return d}
let codePreviewRequestId=0;
function clearCodeImage(selector){
  const preview=$(selector);if(!preview)return;
  preview.dataset.requestId=String(++codePreviewRequestId);
  preview.closest('.scan-preview-layout')?.classList.remove('has-preview');
  const image=preview.querySelector('img');
  if(image?.src.startsWith('blob:'))URL.revokeObjectURL(image.src);
  image?.removeAttribute('src');preview.hidden=true;
}
async function renderCodeImage(value,format,selector){
  const preview=$(selector),image=preview?.querySelector('img'),text=String(value??'').trim();
  if(!preview||!image||!text){clearCodeImage(selector);return}
  const requestId=String(++codePreviewRequestId);
  preview.dataset.requestId=requestId;
  if(image.src.startsWith('blob:'))URL.revokeObjectURL(image.src);
  image.removeAttribute('src');
  const normalized=String(format?.formatName||format||'').toLowerCase().includes('qr')?'qr':'code128';
  preview.dataset.format=normalized;
  const caption=preview.querySelector('figcaption');
  preview.closest('.scan-preview-layout')?.classList.add('has-preview');
  image.alt=normalized==='qr'?'Imagen del código QR leído: '+text:'Imagen del código de barras leído: '+text;
  preview.hidden=false;
  if(caption)caption.textContent='Generando código…';
  try{
    const response=await fetch('/api/code-preview',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({value:text,format:normalized})});
    if(!response.ok){const result=await response.json().catch(()=>({}));throw new Error(result.error||'No se pudo generar el código.')}
    const blob=await response.blob();
    if(preview.dataset.requestId!==requestId||!preview.isConnected||preview.closest('.modal')?.hidden)return;
    image.src=URL.createObjectURL(blob);
    image.alt=normalized==='qr'?'Código QR de '+text:'Código de barras Code 128 de '+text;
    if(caption)caption.textContent=(normalized==='qr'?'Vista previa del QR':'Vista previa del código de barras (Code 128)')+' · '+text;
  }catch(error){
    if(preview.dataset.requestId===requestId&&preview.isConnected&& !preview.closest('.modal')?.hidden){
      if(caption)caption.textContent='No se pudo generar el código: '+error.message;
    }
  }
}
function positionPreviewBesideScanner(readerSelector,videoSelector,controlsSelector,previewSelector,beforeSelector){
  const reader=$(readerSelector),video=$(videoSelector),controls=$(controlsSelector).parentElement,preview=$(previewSelector),before=$(beforeSelector),card=reader.closest('.card');
  const camera=document.createElement('div'),layout=document.createElement('div');
  camera.className='scan-camera';layout.className='scan-preview-layout';
  camera.append(reader,video);layout.append(camera,preview,controls);
  card.insertBefore(layout,before);
}
function queue(){return JSON.parse(localStorage.getItem('si_queue')||'[]')} function setQueue(q){localStorage.setItem('si_queue',JSON.stringify(q));const el=$('#queue'); if(el) el.textContent=q.length?`Pendientes offline: ${q.length}`:''}
async function syncQueue(){if(!navigator.onLine||!token)return;let q=queue(),rest=[];for(const item of q){try{await api('/api/scan',{method:'POST',body:JSON.stringify(item)})}catch(e){rest.push(item)}}setQueue(rest);if(q.length&&!rest.length)alert('Escaneos offline sincronizados')}
window.addEventListener('online',syncQueue);
$('#login-form').onsubmit=async e=>{e.preventDefault();try{const d=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:$('#email').value,password:$('#password').value,mfa:$('#mfa').value})}).then(async r=>{const x=await r.json();if(!r.ok)throw new Error(x.error);return x});token=d.token;me=d.user;localStorage.setItem('si_token',token);show()}catch(x){$('#login-error').textContent=x.message}};
$('#logout').onclick=()=>{token='';localStorage.removeItem('si_token');location.reload()};
function show(){$('#login').hidden=true;$('#shell').hidden=false;$('#nav').innerHTML=NAV.map(([k,v])=>`<button data-v="${k}">${v}</button>`).join('');document.querySelectorAll('#nav button').forEach(b=>b.onclick=()=>go(b.dataset.v));setQueue(queue());syncQueue();go('inicio')}
let stopScan=async()=>{};
async function go(v){try{await stopScan()}catch{};stopScan=async()=>{};['#scan-preview','#eq-scan-preview','#prod-code-preview'].forEach(clearCodeImage);document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('active',b.dataset.v===v));$('#view').classList.toggle('equipment-view',v==='equipos');$('#title').textContent=NAV.find(x=>x[0]===v)[1];try{await VIEWS[v]()}catch(e){$('#view').innerHTML=`<div class="card">${esc(e.message)}</div>`}}
function table(rows,cols,actions){if(!rows.length)return '<div class="card empty">Sin datos todavía. Crea el primero con el formulario.</div>';return `<div class="tablewrap"><table><thead><tr>${cols.map(c=>`<th>${c[1]}</th>`).join('')}${actions?'<th>Acciones</th>':''}</tr></thead><tbody>${rows.map(r=>`<tr>${cols.map(c=>`<td data-label="${c[1]}">${esc(r[c[0]]??'')}</td>`).join('')}${actions?`<td data-label="Acciones"><div class="scanrow">${actions(r)}</div></td>`:''}</tr>`).join('')}</tbody></table></div>`}
const money=c=>'$'+(Number(c||0)/100).toLocaleString('es-MX',{minimumFractionDigits:2});
const uid=()=>{const c=globalThis.crypto;return (c&&c.randomUUID)?c.randomUUID():String(Date.now())+Math.random().toString(16).slice(2)};

let modalScrollY=0;
function lockModalScroll(){if(document.body.classList.contains('modal-open'))return;modalScrollY=window.scrollY;document.body.style.top=`-${modalScrollY}px`;document.body.classList.add('modal-open')}
function unlockModalScroll(){if(!$('#modal').hidden||!$('#equipment-form-modal').hidden)return;document.body.classList.remove('modal-open');document.body.style.top='';window.scrollTo(0,modalScrollY)}
function syncModalEsc(){if($('#modal').hidden&&$('#equipment-form-modal').hidden)document.removeEventListener('keydown',modalEsc);else document.addEventListener('keydown',modalEsc)}
function closeModal(){$('#modal').hidden=true;syncModalEsc();$('#picker-search').hidden=false;$('#picker-list').classList.remove('equipment-detail-grid');$('#picker-list').classList.add('client-list');$('#modal .modal-card').classList.remove('equipment-detail-modal','modal-front');unlockModalScroll()}
function closeEquipmentForm(){if($('#equipment-form-modal').hidden)return;$('#equipment-form-modal').hidden=true;clearCodeImage('#eq-code-preview');syncModalEsc();unlockModalScroll()}
function openEquipmentForm(){lockModalScroll();$('#equipment-form-modal').hidden=false;syncModalEsc()}
function modalEsc(e){if(e.key!=='Escape')return;if(!$('#modal').hidden)closeModal();else closeEquipmentForm()}
document.querySelectorAll('#modal [data-close]').forEach(b=>b.onclick=closeModal);
document.querySelectorAll('#equipment-form-modal [data-close]').forEach(b=>b.onclick=closeEquipmentForm);
function openEquipmentDetails(r){
  const fields=[['id','ID'],['code','Código'],['serial','Serie'],['product_name','Modelo'],['sku','SKU'],['site_name','Sede'],['sublocation_name','Sububicación'],['status','Estado'],['client_code','Código cliente'],['client_name','Cliente'],['responsible_code','Código responsable'],['responsible','Responsable'],['notes','Notas'],['book_value_cents','Valor libro'],['created_at','Creado'],['updated_at','Actualizado']];
  $('#picker-title').textContent='Detalle del equipo '+r.code;
  lockModalScroll();
  $('#modal').classList.add('modal-front');
  $('#picker-search').hidden=true;
  const list=$('#picker-list');
  list.classList.remove('client-list');
  list.classList.add('equipment-detail-grid');
  $('#modal .modal-card').classList.add('equipment-detail-modal');
  list.innerHTML=fields.map(([key,label])=>{const value=key==='book_value_cents'?money(r[key]):(r[key]??'—');return `<div class="equipment-detail-item"><dt>${label}</dt><dd>${esc(value||'—')}</dd></div>`}).join('');
  $('#modal').hidden=false;
  syncModalEsc();
  $('#modal .modal-head button').focus();
}
async function openPicker({title,endpoint,emptyMsg,badge,onPick}){
  $('#picker-title').textContent=title;lockModalScroll();$('#modal').classList.add('modal-front');$('#modal').hidden=false;syncModalEsc();
  const search=$('#picker-search');search.value='';
  let items=[];
  try{items=await api(endpoint)}catch(e){$('#picker-list').innerHTML='<div class="client-empty">'+esc(e.message)+'</div>';return}
  const render=()=>{const q=search.value.trim().toLowerCase();const list=items.filter(c=>!q||(c.code||'').toLowerCase().includes(q)||(c.name||'').toLowerCase().includes(q)).sort((a,b)=>(b.is_internal?1:0)-(a.is_internal?1:0)||String(a.code).localeCompare(String(b.code)));
    $('#picker-list').innerHTML=list.length?list.map(c=>`<button type="button" class="client-option" data-code="${esc(c.code)}"><span><strong>${esc(c.code)}</strong> · ${esc(c.name)}${badge&&badge(c)?' <span class="badge">'+esc(badge(c))+'</span>':''}</span><span>${esc([c.phone,c.email].filter(Boolean).join(' · '))}</span></button>`).join(''):'<div class="client-empty">'+esc(emptyMsg)+'</div>';
    document.querySelectorAll('.client-option').forEach(b=>b.onclick=()=>{const c=items.find(x=>x.code===b.dataset.code);closeModal();if(c)onPick(c)})};
  search.oninput=render;render();search.focus();
}
const openClientModal=onPick=>openPicker({title:'Seleccionar cliente',endpoint:'/api/clients',emptyMsg:'No hay clientes registrados. Créalos en Catálogo.',badge:c=>c.is_internal?'Depósito':'',onPick});
const openResponsibleModal=onPick=>openPicker({title:'Seleccionar responsable',endpoint:'/api/responsibles',emptyMsg:'No hay responsables registrados. Créalos en Catálogo.',onPick});

function loadScriptOnce(src){
  return new Promise((ok,bad)=>{if([...document.scripts].some(x=>x.src&&x.src.includes('html5-qrcode')))return ok();const sc=document.createElement('script');sc.src=src;sc.onload=ok;sc.onerror=()=>bad(new Error('No se pudo cargar lector'));document.head.appendChild(sc)});
}
function createScanner({readerId,videoId,msgId,onCode,zoomInId,zoomOutId,previewId}){
  let stream=null,timer=null,h5=null,last='',lastAt=0;
  const msg=(t)=>{const el=$(msgId); if(el) el.textContent=t;};
  const clearPreview=()=>clearCodeImage(previewId);
  const renderPreview=(value,format)=>renderCodeImage(value,format,previewId);
  const emit=(val,format)=>{if(!val)return;const v=String(val).trim();if(!v)return;const now=Date.now();if(v===last&&now-lastAt<1500)return;last=v;lastAt=now;onCode(v,format);void renderPreview(v,format)};
  const stop=async()=>{clearInterval(timer);timer=null; if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;} const v=$(videoId); if(v){v.srcObject=null; v.style.display='none';} if(h5){try{await h5.stop(); await h5.clear();}catch(_){} h5=null;} };
  const applyFocus=async(track)=>{if(!track)return;try{const modes=track.getCapabilities?.().focusMode||[];const focusMode=modes.includes('continuous')?'continuous':modes.includes('auto')?'auto':null;if(focusMode)await track.applyConstraints({advanced:[{focusMode}]});}catch(_){}};
  const activeTrack=()=>{if(stream)return stream.getVideoTracks()[0]||null;const v=document.querySelector('#'+readerId+' video');return v&&v.srcObject?(v.srcObject.getVideoTracks()[0]||null):null};
  const refocus=()=>{const track=activeTrack();if(track)void applyFocus(track)};
  const setZoom=async(delta)=>{const t=activeTrack();if(!t)return msg('Primero abre la cámara.');const caps=t.getCapabilities?.()||{};if(!caps.zoom)return msg('Este iPhone no ofrece zoom de cámara: mantén 15-25 cm, buena luz o imprime el código más grande.');const min=caps.zoom.min??1,max=caps.zoom.max??1,step=caps.zoom.step??0.2;const s=t.getSettings?.()||{};const base=typeof s.zoom==='number'?s.zoom:min;const z=Math.max(min,Math.min(max,+(base+delta*step).toFixed(2)));try{await t.applyConstraints({advanced:[{zoom:z}]});msg('Zoom x'+z.toFixed(1)+'. Mantén 15-25 cm y buena luz.');}catch(e){msg('Zoom no disponible: '+(e.message||e))}};
  const start=async()=>{await stop();clearPreview(); const formats=['qr_code','code_128','code_39','code_93','ean_13','ean_8','upc_a','upc_e','itf','codabar','data_matrix','pdf417'];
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
        v.onclick=refocus;
        timer=setInterval(async()=>{try{const codes=await det.detect(v); if(codes&&codes[0]) emit(codes[0].rawValue,codes[0].format);}catch(_){}},400);
        msg('Cámara activa. Mantén 15-25 cm y buena luz; toca la imagen para reenfocar o usa Zoom +.'); return;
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
      await h5.start({deviceId:{exact:camId}},{fps:10,qrbox:(vw,vh)=>{const m=Math.floor(Math.min(vw,vh)*0.85); return {width:Math.min(280,m),height:Math.min(200,Math.floor(m*0.72))};},aspectRatio:1.0,videoConstraints:{deviceId:{exact:camId},width:{ideal:1920},height:{ideal:1080},advanced:[{focusMode:'continuous'}]}},(txt,result)=>emit(txt,result?.result?.format?.formatName),()=>{});
      try{ const v=document.querySelector('#'+readerId+' video'); if(v){ v.style.width='100%'; v.style.borderRadius='12px';const reader=$('#'+readerId);if(reader)reader.onclick=refocus;const track=activeTrack();if(track)await applyFocus(track); } }catch(_){}
      msg('Cámara activa. Mantén 15-25 cm y buena luz; toca la imagen para reenfocar o usa Zoom +.');
    }catch(e){ msg('No se pudo abrir lector ('+(e.message||e)+'). Usa HTTPS/localhost y permiso de cámara, o escribe el código.'); }
  };
  if(zoomInId){const b=$(zoomInId);if(b)b.onclick=()=>setZoom(1)}
  if(zoomOutId){const b=$(zoomOutId);if(b)b.onclick=()=>setZoom(-1)}
  return {start,stop,setZoom,clearPreview,renderPreview};
}

const VIEWS={
async inicio(){const d=await api('/api/dashboard');$('#view').innerHTML=`<div class="grid">${[['Equipos',d.equipment],['Instalados',d.installed],['En almacén',d.warehouse],['En taller',d.repair],['Incidencias abiertas',d.open_incidents],['Bajo mínimo',d.below_min],['Valor libro',money(d.book_value_cents)]].map(x=>`<div class="card"><div>${x[0]}</div><div class="metric">${x[1]}</div></div>`).join('')}</div>`},

async escanear(){const sites=await api('/api/sites');cache.sites=sites;$('#view').innerHTML=`<div class="card"><div id="reader" style="width:100%;max-width:520px"></div><video id="cam" playsinline muted style="display:none;width:100%;max-width:520px;border-radius:12px;background:#111"></video><div class="toolbar"><button type="button" id="startcam">Abrir cámara</button><button type="button" class="secondary" id="stopcam">Detener</button><button type="button" class="secondary" id="zoomout">Zoom -</button><button type="button" class="secondary" id="zoomin">Zoom +</button></div><form id="scanform"><label>Código QR o barras<input id="code" required placeholder="Escanea o escribe"></label><figure id="scan-preview" class="scan-preview" hidden><figcaption>Vista previa del código leído</figcaption><img alt="Imagen del código leído"></figure><label>Estado destino<select id="status"><option>IN_WAREHOUSE</option><option>INSTALLED</option><option>IN_REPAIR</option></select></label><label>Sede<select id="site">${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><button>Registrar escaneo</button></form><p id="scanmsg">Soporta QR, Code128, Code39, EAN-13/8, UPC-A/E, ITF, Codabar, DataMatrix (según navegador/dispositivo). También puedes teclear.</p></div>`;
  positionPreviewBesideScanner('#reader','#cam','#startcam','#scan-preview','#scanform');
  const scanner=createScanner({readerId:'reader',videoId:'cam',msgId:'#scanmsg',previewId:'#scan-preview',zoomInId:'#zoomin',zoomOutId:'#zoomout',onCode:(val)=>{ $('#code').value=val; const m=$('#scanmsg'); if(m) m.textContent='Leído: '+val; }});
  $('#code').onchange=()=>scanner.renderPreview($('#code').value,'code128');
  stopScan=async()=>{await scanner.stop();scanner.clearPreview()}; $('#startcam').onclick=scanner.start; $('#stopcam').onclick=scanner.stop;
  $('#scanform').onsubmit=async e=>{e.preventDefault();const code=$('#code').value.trim(); if(!code){$('#scanmsg').textContent='Escribe o escanea un código.';return;} const item={code,status:$('#status').value,site_id:$('#site').value,client_event_id:uid()}; try{const d=await api('/api/scan',{method:'POST',body:JSON.stringify(item)}); $('#scanmsg').textContent=d.duplicate?'Ya estaba registrado, no se duplicó.':d.out_of_radius?'Registrado fuera de radio, queda marcado.':'Escaneo registrado.'; $('#code').value=''; $('#code').focus(); }catch(err){ if(!navigator.onLine){const q=queue(); q.push(item); setQueue(q); $('#scanmsg').textContent='Sin conexión: quedó en cola offline.';} else $('#scanmsg').textContent=err.message; }}; 
},

async equipos(){const [rows,products,sites,subs,clients,responsibles]=await Promise.all([api('/api/equipment'),api('/api/products'),api('/api/sites'),api('/api/sublocations'),api('/api/clients'),api('/api/responsibles')]);cache.clients=clients;const canWrite=!me||me.role!=='LECTURA';
const equipmentActions=r=>`<button type="button" class="secondary eq-detail" data-id="${esc(r.id)}">Ver detalle</button>${canWrite?`<button type="button" class="secondary eq-edit" data-id="${esc(r.id)}">Editar</button><button type="button" class="secondary eq-del" data-id="${esc(r.id)}">Borrar</button>`:''}`;
$('#view').innerHTML=`<div class="toolbar"><label>Importar CSV<input type="file" id="csv" accept=".csv"></label><button id="validate" class="secondary">Validar CSV</button><button id="confirm">Confirmar importación</button><a class="btn secondary" href="/api/equipment/template.csv">Plantilla</a><button id="export" class="secondary">Exportar CSV</button><button id="eq-new">Nuevo equipo</button></div><p id="importmsg"></p>
<div class="card"><h2>Escanear código (QR / barras)</h2><div id="eq-reader" style="width:100%;max-width:420px"></div><video id="eq-cam" playsinline muted style="display:none;width:100%;max-width:420px;border-radius:12px;background:#111"></video><div class="toolbar"><label>Destino del escaneo<select id="scan-target"><option value="code">Código equipo</option><option value="serial">Serie</option><option value="sku">Modelo (SKU)</option></select></label><button type="button" id="eq-startcam">Abrir cámara</button><button type="button" class="secondary" id="eq-stopcam">Detener</button><button type="button" class="secondary" id="eq-zoomout">Zoom -</button><button type="button" class="secondary" id="eq-zoomin">Zoom +</button><button type="button" class="secondary" id="eq-gencode">Generar código</button></div><p id="eq-scanmsg">Escanea QR o código de barras (Code128/EAN/UPC/Code39/ITF/DataMatrix). Si a ≤15 cm sale borroso, aleja a 15-25 cm o usa Zoom +; si no hay etiqueta, usa "Generar código" o escribe manualmente.</p></div>
<form id="new" class="equipment-form"><input type="hidden" name="id" id="eq-id"><label>Código<input name="code" id="eq-code" required placeholder="Escanea, genera o escribe"></label><figure id="eq-code-preview" class="scan-preview" hidden><figcaption>Vista previa del código leído</figcaption><img alt="Imagen del código leído"></figure><label>Serie<input name="serial" id="eq-serial" placeholder="Escanea o escribe (opcional)"></label><label>Modelo<select name="product_id" id="eq-product" required>${products.map(p=>`<option value="${p.id}" data-sku="${esc(p.sku)}">${esc(p.sku)} · ${esc(p.name)}</option>`).join('')}</select></label><label>Sede<select name="site_id" id="eq-site" required>${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><label>Sububicación<select name="sublocation_id" id="eq-sub" required></select></label><label>Estado<select name="status" id="eq-status"><option>IN_WAREHOUSE</option><option>INSTALLED</option><option>IN_REPAIR</option><option>RETIRED</option></select></label><label>Cliente (código obligatorio)<div class="scanrow"><input name="client_code" id="eq-client-code" required placeholder="Ej. CLI-001 o CLI-000 (depósito)" autocomplete="off"><button type="button" class="secondary" id="eq-client-pick">Buscar cliente</button></div><span id="eq-client-info" class="hint"></span></label><label>Responsable (código)<div class="scanrow"><input name="responsible_code" id="eq-responsible-code" placeholder="Ej. RESP-001 (opcional)" autocomplete="off"><button type="button" class="secondary" id="eq-responsible-pick">Buscar responsable</button></div><span id="eq-responsible-info" class="hint"></span></label><label>Notas<textarea name="notes" id="eq-notes"></textarea></label><label>Valor libro (centavos)<input name="book_value_cents" id="eq-value" type="number" min="0" value="0"></label><p id="eq-form-error" class="warn" role="alert"></p><div class="toolbar"><button type="submit" id="eq-save">Crear equipo</button><button type="button" class="secondary" id="eq-cancel" hidden>Cancelar edición</button></div></form><br>${table(rows,[['code','Código'],['serial','Serie'],['product_name','Modelo'],['site_name','Sede'],['sublocation_name','Sububicación'],['status','Estado'],['client_code','Cód. cliente'],['client_name','Cliente'],['responsible_code','Cód. responsable'],['responsible','Responsable'],['book_value_cents','Valor libro']],equipmentActions)}`;
const form=$('#new');
form.classList.remove('card');
positionPreviewBesideScanner('#eq-reader','#eq-cam','#eq-startcam','#eq-code-preview','#eq-scanmsg');
form.prepend($('#eq-reader').closest('.card'));
$('#equipment-form-content').replaceChildren(form);
  const scanner=createScanner({readerId:'eq-reader',videoId:'eq-cam',msgId:'#eq-scanmsg',previewId:'#eq-code-preview',zoomInId:'#eq-zoomin',zoomOutId:'#eq-zoomout',onCode:(val)=>{
    if($('#equipment-form-modal').hidden){resetForm();openEquipmentForm()}
    const target=$('#scan-target').value;
    if(target==='sku'){
      const sel=$('#eq-product');
      const opt=[...sel.options].find(o=>(o.dataset.sku||'').toLowerCase()===val.toLowerCase() || o.textContent.toLowerCase().includes(val.toLowerCase()));
      if(opt){ sel.value=opt.value; $('#eq-scanmsg').textContent='Modelo seleccionado por SKU/código: '+val; }
      else { $('#eq-scanmsg').textContent='Leído ('+val+') pero no coincide con SKU de modelos. Elige el modelo manualmente.'; }
    } else {
      const el=target==='serial'?$('#eq-serial'):$('#eq-code');
      el.value=val; $('#eq-scanmsg').textContent='Leído ('+(target==='serial'?'serie':'código')+'): '+val; el.focus();
    }
    void scanner.stop();
  }});
  stopScan=async()=>{await scanner.stop();scanner.clearPreview()}; $('#eq-startcam').onclick=scanner.start; $('#eq-stopcam').onclick=scanner.stop;
  $('#eq-gencode').onclick=()=>{const v='EQ-'+Date.now().toString(36).toUpperCase(); $('#eq-code').value=v; $('#eq-scanmsg').textContent='Código generado: '+v; scanner.renderPreview(v,'code128');$('#eq-code').focus();};
  let lookupSeq=0;
  const syncClient=async()=>{const seq=++lookupSeq;const v=$('#eq-client-code').value.trim();
    if(!v){const message=stSel.value==='INSTALLED'?'Para instalar, selecciona un cliente real.':'Obligatorio: escribe el código o abre «Buscar cliente».';$('#eq-client-code').setCustomValidity(message);$('#eq-client-info').textContent=message;return}
    try{const c=await api('/api/clients/lookup?code='+encodeURIComponent(v));if(seq!==lookupSeq)return;
      const internalForInstalled=c.is_internal&&stSel.value==='INSTALLED';
      const message=internalForInstalled?'Para instalar, selecciona un cliente real.':'';
      $('#eq-client-code').setCustomValidity(message);
      $('#eq-client-info').textContent=internalForInstalled?message:c.is_internal?'Depósito interno (equipo sin cliente): '+c.code+' · '+c.name:'Cliente: '+c.code+' · '+c.name+(c.phone?' · '+c.phone:'');
    }catch(e){if(seq!==lookupSeq)return;$('#eq-client-code').setCustomValidity('');$('#eq-client-info').textContent='Código no registrado: '+v+' (abre «Buscar cliente»)';}
  };
  let respSeq=0;
  const syncResponsible=async()=>{const seq=++respSeq;const v=$('#eq-responsible-code').value.trim();
    if(!v){$('#eq-responsible-info').textContent='Opcional: escribe el código o abre «Buscar responsable».';return}
    try{const r=await api('/api/responsibles/lookup?code='+encodeURIComponent(v));if(seq!==respSeq)return;
      $('#eq-responsible-info').textContent='Responsable: '+r.code+' · '+r.name+(r.phone?' · '+r.phone:'');
    }catch(e){if(seq!==respSeq)return;$('#eq-responsible-info').textContent='Código no registrado: '+v+' (abre «Buscar responsable»)';}
  };
  const stSel=$('#eq-status');
  const previewSelectedProduct=()=>{const sku=$('#eq-product').selectedOptions[0]?.dataset.sku;if(sku)scanner.renderPreview(sku,'code128');else scanner.clearPreview()};
  const updateSubs=sel=>{const sid=$('#eq-site').value;const list=subs.filter(s=>!sid||s.site_id===sid);$('#eq-sub').innerHTML=list.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('');$('#eq-sub').value=list.some(s=>s.id===sel)?sel:(list[0]?list[0].id:'');};
  stSel.onchange=()=>{const client=$('#eq-client-code');if(stSel.value==='INSTALLED'&&client.value.trim().toUpperCase()==='CLI-000')client.value='';if(stSel.value==='IN_WAREHOUSE'&&!client.value.trim())client.value='CLI-000';syncClient()};
  $('#eq-site').onchange=()=>updateSubs();
  $('#eq-product').onchange=previewSelectedProduct;
  $('#eq-code').onchange=()=>scanner.renderPreview($('#eq-code').value,'code128');
  $('#eq-client-code').oninput=syncClient;
  $('#eq-responsible-code').oninput=syncResponsible;
  updateSubs(); if(stSel.value==='IN_WAREHOUSE'){$('#eq-client-code').value='CLI-000';} syncClient(); syncResponsible();
  $('#eq-client-pick').onclick=()=>openClientModal(c=>{$('#eq-client-code').value=c.code;syncClient();});
  $('#eq-responsible-pick').onclick=()=>openResponsibleModal(r=>{$('#eq-responsible-code').value=r.code;syncResponsible();});
  const resetForm=()=>{form.reset();scanner.clearPreview();$('#eq-id').value='';$('#eq-form-title').textContent='Nuevo equipo';$('#eq-save').textContent='Crear equipo';$('#eq-cancel').hidden=true;$('#eq-form-error').textContent='';updateSubs();if(stSel.value==='IN_WAREHOUSE')$('#eq-client-code').value='CLI-000';syncClient();syncResponsible();};
  $('#eq-new').onclick=()=>{resetForm();openEquipmentForm();previewSelectedProduct();$('#eq-code').focus()};
  $('#eq-cancel').onclick=()=>{resetForm();closeEquipmentForm()};
  const editRow=r=>{
    scanner.clearPreview();
    $('#eq-id').value=r.id||'';$('#eq-form-title').textContent='Editar equipo: '+(r.code||'');$('#eq-save').textContent='Guardar cambios';$('#eq-cancel').hidden=false;
    $('#eq-code').value=r.code||'';$('#eq-serial').value=r.serial||'';$('#eq-product').value=r.product_id||'';$('#eq-site').value=r.site_id||'';updateSubs(r.sublocation_id||'');
    stSel.value=r.status||'IN_WAREHOUSE';$('#eq-client-code').value=r.client_code||'CLI-000';$('#eq-responsible-code').value=r.responsible_code||'';$('#eq-notes').value=r.notes||'';$('#eq-value').value=r.book_value_cents??0;
    $('#eq-form-error').textContent='';syncClient();syncResponsible();openEquipmentForm();previewSelectedProduct();$('#eq-code').focus();
  };
  $('#view').onclick=async e=>{
    const detail=e.target.closest('.eq-detail'), edit=e.target.closest('.eq-edit'), del=e.target.closest('.eq-del');
    if(detail){const r=rows.find(x=>x.id===detail.dataset.id);if(r)openEquipmentDetails(r);return}
    if(edit){const r=rows.find(x=>x.id===edit.dataset.id);if(r)editRow(r);return}
    if(del){const r=rows.find(x=>x.id===del.dataset.id);if(!r||!confirm('¿Eliminar el equipo '+r.code+'?'))return;
      try{await api('/api/equipment/'+r.id,{method:'DELETE'});go('equipos')}catch(err){$('#importmsg').textContent=err.message}}
  };
  form.onsubmit=async e=>{e.preventDefault();$('#eq-form-error').textContent='';try{const fd=Object.fromEntries(new FormData(e.target)); const id=fd.id||''; delete fd.id;
    fd.code=(fd.code||'').trim(); fd.serial=(fd.serial||'').trim(); fd.client_code=(fd.client_code||'').trim(); fd.responsible_code=(fd.responsible_code||'').trim(); delete fd.client_name;
    if(fd.book_value_cents!=='')fd.book_value_cents=Number(fd.book_value_cents);
    if(!fd.code){$('#eq-form-error').textContent='El código es obligatorio (escanea, genera o escribe).'; return;}
    if(!fd.client_code){$('#eq-form-error').textContent='El código de cliente es obligatorio.'; return;}
    await api('/api/equipment'+(id?'/'+id:''),{method:id?'PUT':'POST',body:JSON.stringify(fd)});closeEquipmentForm();go('equipos');
  }catch(err){$('#eq-form-error').textContent=err.message;}};
  if(!canWrite){$('#eq-new').hidden=true;document.querySelectorAll('.toolbar #validate,.toolbar #confirm').forEach(b=>b.hidden=true);}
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

async movimientos(){const rows=await api('/api/movements');$('#view').innerHTML=rows.length?table(rows,[['created_at','Fecha'],['code','Equipo'],['type','Tipo'],['from_status','Antes'],['to_status','Después'],['out_of_radius','Fuera de radio'],['user_email','Usuario']]):'<div class="card empty"><p>Aún no hay movimientos. Se generan al pulsar «Registrar escaneo» en la sección Escanear; no se crean desde un formulario.</p><button id="open-scan">Ir a Escanear</button></div>';if(!rows.length)$('#open-scan').onclick=()=>go('escanear')},

async incidencias(){const [rows,eq]=await Promise.all([api('/api/incidents'),api('/api/equipment')]);$('#view').innerHTML=`<form id="newinc" class="card"><h2>Nueva incidencia</h2><label>Equipo<select name="equipment_id">${eq.map(e=>`<option value="${e.id}">${esc(e.code)}</option>`).join('')}</select></label><label>Título<input name="title" required></label><label>Severidad<select name="severity"><option>BAJA</option><option>MEDIA</option><option>ALTA</option><option>CRITICA</option></select></label><label>Descripción<textarea name="description"></textarea></label><button>Crear incidencia</button></form><br>${table(rows,[['equipment_code','Equipo'],['title','Título'],['severity','Severidad'],['status','Estado'],['sla_due_at','Vence SLA'],['destination','Destino']])}<div class="card"><h2>Cerrar incidencia</h2><label>ID<input id="iid"></label><label>Destino<select id="idest"><option>TALLER</option><option>REPARADO</option><option>BAJA</option></select></label><button id="iclose">Cerrar con destino</button></div>`;
  $('#newinc').onsubmit=async e=>{e.preventDefault();await api('/api/incidents',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});go('incidencias')};
  $('#iclose').onclick=async()=>{const id=$('#iid').value.trim();if(!id){alert('Indica ID de incidencia');return;}try{await api(`/api/incidents/${id}/close`,{method:'POST',body:JSON.stringify({destination:$('#idest').value})});go('incidencias')}catch(e){alert(e.message)}};
},

async catalogo(){const [sites,subs,products,clients,responsibles]=await Promise.all([api('/api/sites'),api('/api/sublocations'),api('/api/products'),api('/api/clients'),api('/api/responsibles')]);cache.clients=clients;$('#view').innerHTML=`<div class="grid"><form id="site" class="card"><h2>Sede</h2><label>Nombre<input name="name" required></label><label>Ciudad<input name="city"></label><button>Crear sede</button></form><form id="sub" class="card"><h2>Sububicación</h2><label>Sede<select name="site_id">${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><label>Nombre<input name="name" required></label><button>Crear sububicación</button></form><form id="prod" class="card"><h2>Modelo</h2><label>SKU<input name="sku" required></label><figure id="prod-code-preview" class="scan-preview" hidden><figcaption>Código de barras Code 128 · SKU</figcaption><img alt="Código de barras Code 128 del SKU"></figure><label>Nombre<input name="name" required></label><label>Mínimo<input name="min_stock" type="number" value="0"></label><button>Crear modelo</button></form><form id="client" class="card"><h2>Cliente</h2><label>Código<input name="code" required placeholder="CLI-001"></label><label>Nombre<input name="name" required></label><label>Teléfono<input name="phone"></label><label>Correo<input name="email" type="email"></label><button>Crear cliente</button></form><form id="responsible" class="card"><h2>Responsable</h2><label>Código<input name="code" required placeholder="RESP-001"></label><label>Nombre<input name="name" required></label><label>Teléfono<input name="phone"></label><label>Correo<input name="email" type="email"></label><button>Crear responsable</button></form></div><h2>Sedes</h2>${table(sites,[['name','Sede'],['city','Ciudad']])}<h2>Sububicaciones</h2>${table(subs,[['site_name','Sede'],['name','Sububicación']])}<h2>Modelos</h2>${table(products,[['sku','SKU'],['name','Modelo'],['min_stock','Mínimo']])}<h2>Clientes</h2>${table(clients.map(c=>({...c,name:c.is_internal?c.name+' (interno, no instalar)':c.name})),[['code','Código'],['name','Nombre'],['phone','Teléfono'],['email','Correo'],['active','Activo']])}<h2>Responsables</h2>${table(responsibles,[['code','Código'],['name','Nombre'],['phone','Teléfono'],['email','Correo'],['active','Activo']])}`;
  const skuInput=$('#prod [name="sku"]');let skuPreviewTimer;
  skuInput.oninput=()=>{clearTimeout(skuPreviewTimer);const sku=skuInput.value.trim();if(!sku){clearCodeImage('#prod-code-preview');return}skuPreviewTimer=setTimeout(()=>renderCodeImage(sku,'code128','#prod-code-preview'),300)};
  for(const [id,path] of [['site','/api/sites'],['sub','/api/sublocations'],['prod','/api/products'],['client','/api/clients'],['responsible','/api/responsibles']])$('#'+id).onsubmit=async e=>{e.preventDefault();const o=Object.fromEntries(new FormData(e.target));if(o.min_stock)o.min_stock=Number(o.min_stock);await api(path,{method:'POST',body:JSON.stringify(o)});go('catalogo')};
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
