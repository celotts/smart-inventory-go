const $=s=>document.querySelector(s), esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let token=localStorage.getItem('si_token')||'', me=null, cache={};
const NAV=[['inicio','Inicio'],['escanear','Escanear'],['equipos','Equipos'],['existencias','Existencias'],['conteo','Conteo'],['movimientos','Movimientos'],['incidencias','Incidencias'],['catalogo','Catálogo'],['usuarios','Usuarios'],['auditoria','Auditoría']];
// Cuando el servicio no responde, el navegador solo dice «Failed to fetch».
// Todo el frente pasa por fetchServer/api para mostrar en su lugar este
// aviso, nunca el error crudo del navegador ni detalles de operación.
const SERVER_DOWN_MSG='Servicio no disponible, consulte con el administrador.';
function serverDownError(){const e=new Error(SERVER_DOWN_MSG);e.network=true;return e}
async function fetchServer(path,opt={},timeoutMs=15000){
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),timeoutMs);
  try{return await fetch(path,{...opt,signal:controller.signal})}
  catch{throw serverDownError()}
  finally{clearTimeout(timer)}
}
async function api(path,opt={}){
  const r=await fetchServer(path,{...opt,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token,...(opt.headers||{})}});
  const d=await r.json().catch(()=>({}));
  if(!r.ok){const e=new Error(d.error||'No se pudo completar');e.status=r.status;throw e}
  return d;
}

const CODE_FORMAT_LABELS={qr:'Código QR',code128:'Código de barras (Code 128)',code39:'Código de barras (Code 39)',ean13:'Código de barras (EAN-13)',upca:'Código de barras (UPC-A)',itf14:'Código de barras (ITF-14)'};
function gs1CheckDigit(data){let sum=0;for(let i=0;i<data.length;i++){const d=Number(data[data.length-1-i]);sum+=i%2===0?d*3:d}return (10-sum%10)%10}
function gs1Valid(value,total){return new RegExp('^\\d{'+total+'}$').test(value)&&Number(value[total-1])===gs1CheckDigit(value.slice(0,total-1))}
// Normaliza el formato que reporta la cámara/foto; sin formato (tecleado o
// lector USB) infiere EAN-13/UPC-A/ITF-14 solo si el dígito de control cuadra,
// y cualquier otro código queda como Code 128 interno.
function normalizeCodeFormat(format,value){
  const raw=String(format?.formatName||format||'').toLowerCase().replace(/[\s-]/g,'_');
  const map={qr:'qr',qr_code:'qr',code128:'code128',code_128:'code128',code39:'code39',code_39:'code39',ean13:'ean13',ean_13:'ean13',upca:'upca',upc_a:'upca',itf:'itf14',itf14:'itf14',itf_14:'itf14'};
  if(map[raw])return map[raw];
  const text=String(value??'').trim();
  if(gs1Valid(text,13))return 'ean13';
  if(gs1Valid(text,12))return 'upca';
  if(gs1Valid(text,14))return 'itf14';
  return 'code128';
}
// Valida el dígito de control cuando el formato es conocido (cámara/foto).
function validateScannedCode(value,format){
  let normalized=normalizeCodeFormat(format,value),text=String(value??'').trim();
  if(normalized==='code39')text=text.replace(/^\*|\*$/g,'');
  if(['ean13','upca','itf14'].includes(normalized))text=text.replace(/[\s-]/g,'');
  // UPC-A suele leerse como EAN-13 con cero inicial: se devuelve como UPC-A.
  if(normalized==='ean13'&&text.length===13&&text[0]==='0'&&gs1Valid(text.slice(1),12))return {ok:true,format:'upca',value:text.slice(1)};
  if(normalized==='upca'&&text.length===13&&text[0]==='0')text=text.slice(1);
  // ITF genérico de otra longitud no es ITF-14: se acepta sin rechazar la lectura.
  if(normalized==='itf14'&&!/^\d{14}$/.test(text))return {ok:true,format:'code128',value:text};
  const totals={ean13:13,upca:12,itf14:14};
  if(totals[normalized]&&!gs1Valid(text,totals[normalized]))return {ok:false,format:normalized,value:text,message:'El dígito de control del código '+CODE_FORMAT_LABELS[normalized].replace('Código de barras ','')+' no cuadra. Vuelve a escanearlo completo.'};
  if(normalized==='code39'&&!/^[A-Z0-9\-.$\/+% ]+$/.test(text.toUpperCase()))return {ok:false,format:normalized,value:text,message:'El código Code 39 trae caracteres no válidos. Vuelve a escanearlo.'};
  return {ok:true,format:normalized,value:text};
}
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
  const normalized=normalizeCodeFormat(format,text);
  preview.dataset.format=normalized;
  const caption=preview.querySelector('figcaption');
  preview.closest('.scan-preview-layout')?.classList.add('has-preview');
  image.alt='Imagen del '+CODE_FORMAT_LABELS[normalized].toLowerCase()+' leído: '+text;
  preview.hidden=false;
  if(caption)caption.textContent='Generando código…';
  try{
    let blob=null,lastError=null;
    for(let attempt=0;attempt<3&&!blob;attempt++){
      try{
        const response=await fetchServer('/api/code-preview',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({value:text,format:normalized})});
        if(!response.ok){const result=await response.json().catch(()=>({}));throw new Error(result.error||'No se pudo generar el código.')}
        blob=await response.blob();
      }catch(error){lastError=error;if(error.network)break;if(attempt<2)await new Promise(r=>setTimeout(r,600));}
    }
    if(!blob)throw lastError||new Error('No se pudo generar el código.');
    if(preview.dataset.requestId!==requestId||!preview.isConnected||preview.closest('.modal')?.hidden)return;
    image.src=URL.createObjectURL(blob);
    image.alt=CODE_FORMAT_LABELS[normalized]+' de '+text;
    if(caption)caption.textContent=CODE_FORMAT_LABELS[normalized]+' · '+text;
  }catch(error){
    if(preview.dataset.requestId===requestId&&preview.isConnected&& !preview.closest('.modal')?.hidden){
      if(caption)caption.textContent='No se pudo generar el código: '+error.message;
    }
  }
}
let scanPreviewTimer=null;
function showScannedCode(value,format,immediate=false){
  const box=$('#scan-code-value'),text=String(value??'').trim();
  box?.classList.toggle('has-code',!!text);
  clearTimeout(scanPreviewTimer);
  if(!text){
    clearCodeImage('#scan-code-preview');
    const preview=$('#scan-code-preview'),image=preview?.querySelector('img'),caption=preview?.querySelector('figcaption');
    if(preview)preview.hidden=false;
    if(image){image.removeAttribute('src');image.alt='';}
    if(caption)caption.textContent='Esperando código…';
    return;
  }
  const render=()=>{void renderCodeImage(text,format,'#scan-code-preview')};
  if(immediate)render();else scanPreviewTimer=setTimeout(render,300);
}
function positionScanner(readerSelector,videoSelector,controlsSelector,beforeSelector,options={}){
  const reader=$(readerSelector),video=$(videoSelector),controls=$(controlsSelector).parentElement,before=$(beforeSelector),card=reader.closest('.card');
  const camera=document.createElement('div'),layout=document.createElement('div');
  camera.className='scan-camera';layout.className='scan-preview-layout'+(options.original?' scan-original-layout':'');
  reader.classList.add('scan-reader');video.classList.add('scan-video');
  if(options.placeholder!==false){
    const cameraPlaceholder=document.createElement('div');
    cameraPlaceholder.className='scan-camera-placeholder';cameraPlaceholder.textContent='Presiona «Abrir cámara» para comenzar.';
    camera.append(cameraPlaceholder);
  }
  camera.append(reader,video);
  if(options.guide!==false){
    const guide=document.createElement('div'),guideLabel=document.createElement('span');
    guide.className='scan-guide';guide.setAttribute('aria-hidden','true');
    guideLabel.className='scan-guide-label';guideLabel.textContent='Centra el código de barras o QR';
    guide.append(guideLabel);camera.append(guide);
  }
  layout.append(camera);
  if(options.previewSelector){const preview=$(options.previewSelector);if(preview)layout.append(preview);}
  layout.append(controls);
  card.insertBefore(layout,before);
}
function queue(){return JSON.parse(localStorage.getItem('si_queue')||'[]')} function setQueue(q){localStorage.setItem('si_queue',JSON.stringify(q));const el=$('#queue'); if(el) el.textContent=q.length?`Pendientes offline: ${q.length}`:''}
async function syncQueue(){if(!navigator.onLine||!token)return;let q=queue(),rest=[];for(const item of q){try{await api('/api/scan',{method:'POST',body:JSON.stringify(item)})}catch(e){rest.push(item)}}setQueue(rest);if(q.length&&!rest.length)alert('Escaneos offline sincronizados')}
window.addEventListener('online',syncQueue);
$('#login-form').onsubmit=async e=>{
  e.preventDefault();
  const errEl=$('#login-error'),btn=e.target.querySelector('button');
  errEl.textContent='';btn.disabled=true;btn.textContent='Entrando…';
  try{
    const r=await fetchServer('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:$('#email').value,password:$('#password').value,mfa:$('#mfa').value})},10000);
    const d=await r.json().catch(()=>({}));
    if(!r.ok)throw new Error(d.error||'No se pudo iniciar sesión');
    token=d.token;me=d.user;localStorage.setItem('si_token',token);show();
  }catch(x){errEl.textContent=x?.message||'No se pudo iniciar sesión'}
  finally{btn.disabled=false;btn.textContent='Entrar'}
};
// Si la pantalla viene de la caché (service worker) pero el servicio no
// responde, avisar de inmediato en vez de esperar al intento de login.
fetchServer('/health',{},4000).catch(()=>{if(!$('#login').hidden)$('#login-error').textContent=SERVER_DOWN_MSG});
$('#logout').onclick=()=>{token='';localStorage.removeItem('si_token');location.reload()};
function show(){$('#login').hidden=true;$('#shell').hidden=false;$('#nav').innerHTML=NAV.map(([k,v])=>`<button data-v="${k}">${v}</button>`).join('');document.querySelectorAll('#nav button').forEach(b=>b.onclick=()=>go(b.dataset.v));setQueue(queue());syncQueue();go('inicio')}
let stopScan=async()=>{};
async function go(v){try{await stopScan()}catch{};stopScan=async()=>{};clearCodeImage('#prod-code-preview');document.querySelectorAll('#nav button').forEach(b=>b.classList.toggle('active',b.dataset.v===v));$('#view').classList.toggle('equipment-view',v==='equipos');$('#title').textContent=NAV.find(x=>x[0]===v)[1];try{await VIEWS[v]()}catch(e){$('#view').innerHTML=`<div class="card">${esc(e.message)}</div>`}}
function table(rows,cols,actions){if(!rows.length)return '<div class="card empty">Sin datos todavía. Crea el primero con el formulario.</div>';return `<div class="tablewrap"><table><thead><tr>${cols.map(c=>`<th>${c[1]}</th>`).join('')}${actions?'<th>Acciones</th>':''}</tr></thead><tbody>${rows.map(r=>`<tr>${cols.map(c=>`<td data-label="${c[1]}">${esc(r[c[0]]??'')}</td>`).join('')}${actions?`<td data-label="Acciones"><div class="scanrow">${actions(r)}</div></td>`:''}</tr>`).join('')}</tbody></table></div>`}
const money=c=>'$'+(Number(c||0)/100).toLocaleString('es-MX',{minimumFractionDigits:2});
const uid=()=>{const c=globalThis.crypto;return (c&&c.randomUUID)?c.randomUUID():String(Date.now())+Math.random().toString(16).slice(2)};

let modalScrollY=0;
function lockModalScroll(){if(document.body.classList.contains('modal-open'))return;modalScrollY=window.scrollY;document.body.style.top=`-${modalScrollY}px`;document.body.classList.add('modal-open')}
function unlockModalScroll(){if(!$('#modal').hidden||!$('#equipment-form-modal').hidden)return;document.body.classList.remove('modal-open');document.body.style.top='';window.scrollTo(0,modalScrollY)}
function syncModalEsc(){if($('#modal').hidden&&$('#equipment-form-modal').hidden)document.removeEventListener('keydown',modalEsc);else document.addEventListener('keydown',modalEsc)}
function closeModal(){$('#modal').hidden=true;syncModalEsc();$('#picker-search').hidden=false;$('#picker-list').classList.remove('equipment-detail-grid');$('#picker-list').classList.add('client-list');$('#modal .modal-card').classList.remove('equipment-detail-modal','modal-front');unlockModalScroll()}
function closeEquipmentForm(){if($('#equipment-form-modal').hidden)return;$('#equipment-form-modal').hidden=true;syncModalEsc();unlockModalScroll()}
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

const html5QrcodeURL='https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js';
function html5ReaderConfig(){
  const F=window.Html5QrcodeSupportedFormats;
  if(!F)return {verbose:false};
  const formats=[F.QR_CODE,F.CODE_128,F.CODE_39,F.EAN_13,F.EAN_8,F.UPC_A,F.UPC_E,F.ITF,F.CODABAR,F.DATA_MATRIX,F.PDF_417].filter(f=>f!==undefined);
  return {formatsToSupport:formats,verbose:false,experimentalFeatures:{useBarCodeDetectorIfSupported:false}};
}
const heicConverterURL='https://cdn.jsdelivr.net/npm/heic-to@1.6.7/dist/iife/heic-to.js';
const tiffPakoURL='https://cdn.jsdelivr.net/npm/pako@1.0.11/dist/pako.min.js';
const tiffDecoderURL='https://cdn.jsdelivr.net/npm/utif@3.1.0/UTIF.min.js';
const scriptLoadPromises=new Map();
function loadScriptOnce(src,isReady,loadError){
  if(isReady())return Promise.resolve();
  const pending=scriptLoadPromises.get(src);
  if(pending)return pending;
  const promise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');script.src=src;script.async=true;
    script.onload=()=>{
      scriptLoadPromises.delete(src);
      if(isReady()){resolve();return}
      script.remove();reject(new Error('El componente cargó, pero no se pudo inicializar.'));
    };
    script.onerror=()=>{
      scriptLoadPromises.delete(src);script.remove();reject(new Error(loadError));
    };
    document.head.appendChild(script);
  });
  scriptLoadPromises.set(src,promise);
  return promise;
}
function isHeicFile(file){
  return /\.(heic|heif)$/i.test(file?.name||'')||/^image\/hei[cf](?:-sequence)?$/i.test(file?.type||'');
}
function isTiffFile(file){
  return /\.(tif|tiff)$/i.test(file?.name||'')||/^image\/(?:x-)?tiff$/i.test(file?.type||'');
}
function isImageFile(file){
  return Boolean(file&&(file.type.startsWith('image/')||/\.(png|jpe?g|gif|webp|avif|bmp|svg|tif|tiff|heic|heif|jxl)$/i.test(file.name||'')));
}
async function convertTiffToPng(file,onStatus){
  onStatus('Convirtiendo TIFF a PNG en este dispositivo…');
  await loadScriptOnce(tiffPakoURL,()=>Boolean(window.pako),'No se pudo cargar el soporte TIFF. Comprueba tu conexión e inténtalo de nuevo.');
  await loadScriptOnce(tiffDecoderURL,()=>Boolean(window.UTIF),'No se pudo cargar el lector TIFF. Comprueba tu conexión e inténtalo de nuevo.');
  const buffer=await file.arrayBuffer();
  let pages;
  try{pages=window.UTIF.decode(buffer)}catch(error){throw new Error('No se pudo decodificar la imagen TIFF. '+(error.message||'El archivo puede estar dañado o usar una compresión no compatible.'))}
  const page=pages?.[0],tagValue=value=>Array.isArray(value)||ArrayBuffer.isView(value)?value[0]:value;
  const width=Number(tagValue(page?.t256)),height=Number(tagValue(page?.t257));
  if(!page||!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1)throw new Error('El archivo TIFF no contiene una imagen válida.');
  if(width*height>40_000_000)throw new Error('La imagen TIFF supera 40 megapíxeles y no se puede procesar con seguridad en el navegador.');
  try{
    window.UTIF.decodeImage(buffer,page);
    const rgba=window.UTIF.toRGBA8(page),canvas=document.createElement('canvas');
    canvas.width=width;canvas.height=height;
    const context=canvas.getContext('2d');
    if(!context)throw new Error('No se pudo preparar la imagen TIFF.');
    const pixels=context.createImageData(width,height);
    pixels.data.set(rgba);context.putImageData(pixels,0,0);
    const png=await new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('No se pudo convertir la imagen TIFF a PNG.')),'image/png'));
    return new File([png],(file.name||'foto').replace(/\.(tif|tiff)$/i,'')+'.png',{type:'image/png',lastModified:file.lastModified});
  }catch(error){throw new Error('No se pudo convertir la imagen TIFF. '+(error.message||'El archivo puede estar dañado o usar una compresión no compatible.'))}
}
async function preparePhotoImage(file,onStatus){
  if(!isImageFile(file))throw new Error('Selecciona una imagen válida.');
  if(isTiffFile(file))return convertTiffToPng(file,onStatus);
  if(!isHeicFile(file))return file;
  onStatus('Convirtiendo foto HEIC a JPEG en este dispositivo…');
  await loadScriptOnce(heicConverterURL,()=>typeof window.HeicTo==='function','No se pudo cargar el conversor HEIC. Comprueba tu conexión e inténtalo de nuevo.');
  let converted;
  try{converted=await window.HeicTo({blob:file,type:'image/jpeg',quality:.92})}
  catch(error){throw new Error('No se pudo convertir la foto HEIC. '+(error.message||'Prueba guardarla como JPG.'))}
  const blob=converted;
  if(!(blob instanceof Blob)||!blob.size)throw new Error('El conversor HEIC no produjo una imagen JPEG válida.');
  return new File([blob],(file.name||'foto').replace(/\.(heic|heif)$/i,'')+'.jpg',{type:'image/jpeg',lastModified:file.lastModified});
}
function thresholdQrCanvas(canvas){
  const context=canvas.getContext('2d',{willReadFrequently:true});
  if(!context)throw new Error('No se pudo preparar la imagen.');
  const pixels=context.getImageData(0,0,canvas.width,canvas.height),histogram=new Uint32Array(256);
  let totalLuminance=0;
  for(let i=0;i<pixels.data.length;i+=4){
    const luminance=Math.round(.299*pixels.data[i]+.587*pixels.data[i+1]+.114*pixels.data[i+2]);
    histogram[luminance]++;totalLuminance+=luminance;
  }
  let backgroundWeight=0,backgroundLuminance=0,bestVariance=-1,threshold=127;
  for(let level=0;level<256;level++){
    backgroundWeight+=histogram[level];if(!backgroundWeight)continue;
    const foregroundWeight=pixels.data.length/4-backgroundWeight;if(!foregroundWeight)break;
    backgroundLuminance+=level*histogram[level];
    const difference=backgroundLuminance/backgroundWeight-(totalLuminance-backgroundLuminance)/foregroundWeight;
    const variance=backgroundWeight*foregroundWeight*difference*difference;
    if(variance>bestVariance){bestVariance=variance;threshold=level;}
  }
  threshold=Math.max(70,Math.min(210,threshold));
  for(let i=0;i<pixels.data.length;i+=4){
    const luminance=.299*pixels.data[i]+.587*pixels.data[i+1]+.114*pixels.data[i+2],value=luminance<threshold?0:255;
    pixels.data[i]=value;pixels.data[i+1]=value;pixels.data[i+2]=value;
  }
  context.putImageData(pixels,0,0);
  return canvas;
}
function upscaleQrCanvas(source){
  const scale=Math.max(1,Math.min(4,1600/Math.max(source.width,source.height)));
  if(scale===1)return source;
  const canvas=document.createElement('canvas');
  canvas.width=Math.round(source.width*scale);canvas.height=Math.round(source.height*scale);
  const context=canvas.getContext('2d');
  if(!context)throw new Error('No se pudo ampliar la imagen.');
  context.imageSmoothingEnabled=false;context.drawImage(source,0,0,canvas.width,canvas.height);
  return canvas;
}
async function qrImageVariants(file){
  if(!isImageFile(file))throw new Error('Selecciona una imagen válida.');
  let image,objectUrl,bitmapError;
  try{
    if('createImageBitmap' in window){
      try{image=await createImageBitmap(file)}catch(error){bitmapError=error}
    }
    if(!image){
      objectUrl=URL.createObjectURL(file);image=new Image();image.src=objectUrl;
      try{await image.decode()}catch(error){throw new Error('Este navegador no pudo decodificar el formato de la imagen. Prueba JPG, PNG, WebP, AVIF, TIFF o HEIC/HEIF. '+(error.message||bitmapError?.message||''))}
    }
    const sourceWidth=image.width||image.naturalWidth,sourceHeight=image.height||image.naturalHeight;
    if(!sourceWidth||!sourceHeight)throw new Error('No se pudo abrir la imagen.');
    const scale=Math.min(2,1600/Math.max(sourceWidth,sourceHeight));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(sourceWidth*scale));canvas.height=Math.max(1,Math.round(sourceHeight*scale));
    const context=canvas.getContext('2d',{willReadFrequently:true});
    if(!context)throw new Error('No se pudo preparar la imagen.');
    context.imageSmoothingEnabled=scale<1;
    if(scale<1)context.imageSmoothingQuality='high';
    context.drawImage(image,0,0,canvas.width,canvas.height);
    const toPng=(source,name)=>new Promise((resolve,reject)=>source.toBlob(blob=>blob?resolve(new File([blob],name,{type:'image/png'})):reject(new Error('No se pudo procesar la imagen.')),'image/png'));
    const variants=[file,await toPng(canvas,'qr-enlarged.png')],cropWidth=Math.max(1,Math.round(canvas.width*.6));
    const cropPositions=[...new Set([0,Math.round((canvas.width-cropWidth)/2),canvas.width-cropWidth])];
    const crops=cropPositions.map(x=>{
      const crop=document.createElement('canvas');crop.width=cropWidth;crop.height=canvas.height;
      const cropContext=crop.getContext('2d');
      if(!cropContext)throw new Error('No se pudo recortar la imagen.');
      cropContext.drawImage(canvas,x,0,cropWidth,canvas.height,0,0,cropWidth,canvas.height);
      return upscaleQrCanvas(crop);
    });
    variants.push(await toPng(thresholdQrCanvas(canvas),'qr-high-contrast.png'));
    for(let i=0;i<crops.length;i++)variants.push(await toPng(crops[i],`qr-crop-${i}.png`));
    for(let i=0;i<crops.length;i++)variants.push(await toPng(thresholdQrCanvas(crops[i]),`qr-crop-${i}-high-contrast.png`));
    return variants;
  }finally{
    image?.close?.();
    if(objectUrl)URL.revokeObjectURL(objectUrl);
  }
}
function createScanner({readerId,videoId,msgId,onCode,zoomInId,zoomOutId,continuous=false}){
  let stream=null,timer=null,fallbackTimer=null,timeoutTimer=null,timeoutGeneration=-1,h5=null,last='',lastAt=0,scanGeneration=0,accepting=false,watchdog=null,watchLastTime=-1,watchStallSince=0,watchRestarts=0;
  const SCAN_TIMEOUT_MS=30000;
  const msg=(t)=>{const el=$(msgId); if(el) el.textContent=t;};
  const emit=(val,format)=>{if(!accepting||!val)return false;const raw=String(val).trim();if(!raw)return false;const check=validateScannedCode(raw,format);if(!check.ok){msg(check.message);return false}const v=check.value||raw;format=check.format;const now=Date.now();if(v===last&&now-lastAt<1500){lastAt=now;return true}last=v;lastAt=now;watchRestarts=0;onCode(v,format);if(!continuous){accepting=false;void stop()}return true};
  const setCameraActive=active=>{const camera=$('#'+readerId)?.closest('.scan-camera'),layout=camera?.parentElement;camera?.classList.toggle('is-active',active);layout?.classList.toggle('has-active-camera',active)};
  const stopNative=()=>{clearInterval(timer);timer=null;clearTimeout(fallbackTimer);fallbackTimer=null;if(stream){stream.getTracks().forEach(t=>t.stop());stream=null;}const v=$('#'+videoId);if(v){v.srcObject=null;v.style.display='none';}};
  const stop=async()=>{scanGeneration++;accepting=false;clearInterval(watchdog);watchdog=null;watchLastTime=-1;watchStallSince=0;clearTimeout(timeoutTimer);timeoutTimer=null;timeoutGeneration=-1;setCameraActive(false);stopNative();if(h5){const reader=h5;h5=null;try{await reader.stop();await reader.clear();}catch(_){}}};
  const armTimeout=generation=>{if(continuous)return;if(timeoutGeneration===generation&&timeoutTimer)return;clearTimeout(timeoutTimer);timeoutGeneration=generation;timeoutTimer=setTimeout(()=>{timeoutTimer=null;timeoutGeneration=-1;if(generation!==scanGeneration||!accepting)return;void stop().then(()=>{if(generation+1===scanGeneration)msg('Cámara cerrada por tiempo sin lectura. Presiona «Abrir cámara» para intentarlo de nuevo.')})},SCAN_TIMEOUT_MS)};
  const applyFocus=async(track)=>{if(!track)return;try{const modes=track.getCapabilities?.().focusMode||[];const focusMode=modes.includes('continuous')?'continuous':modes.includes('auto')?'auto':null;if(focusMode)await track.applyConstraints({advanced:[{focusMode}]});}catch(_){}};
  const activeTrack=()=>{if(stream)return stream.getVideoTracks()[0]||null;const v=document.querySelector('#'+readerId+' video');return v&&v.srcObject?(v.srcObject.getVideoTracks()[0]||null):null};
  const refocus=()=>{const track=activeTrack();if(track)void applyFocus(track)};
  const setZoom=async(delta)=>{const t=activeTrack();if(!t)return msg('Primero abre la cámara.');const caps=t.getCapabilities?.()||{};if(!caps.zoom)return msg('Este iPhone no ofrece zoom de cámara: mantén 15-25 cm, buena luz o imprime el código más grande.');const min=caps.zoom.min??1,max=caps.zoom.max??1,step=caps.zoom.step??0.2;const s=t.getSettings?.()||{};const base=typeof s.zoom==='number'?s.zoom:min;const z=Math.max(min,Math.min(max,+(base+delta*step).toFixed(2)));try{await t.applyConstraints({advanced:[{zoom:z}]});msg('Zoom x'+z.toFixed(1)+'. Mantén 15-25 cm y buena luz.');}catch(e){msg('Zoom no disponible: '+(e.message||e))}};
  const startHtml5=async(generation)=>{
    await loadScriptOnce(html5QrcodeURL,()=>Boolean(window.Html5Qrcode),'No se pudo cargar el lector de códigos. Comprueba tu conexión e inténtalo de nuevo.');
    if(!window.Html5Qrcode)throw new Error('Lector no disponible');
    if(generation!==scanGeneration)return;
    h5=new window.Html5Qrcode(readerId,html5ReaderConfig());
    const cams=await window.Html5Qrcode.getCameras();
    if(generation!==scanGeneration){await h5.clear();h5=null;return;}
    const camId=(cams&&cams.length?(cams.find(c=>/back|rear|environment/i.test(c.label))||cams[cams.length-1]).id:null);
    if(!camId)throw new Error('No se encontró cámara');
    await h5.start({deviceId:{exact:camId}},{fps:15,aspectRatio:1.777,disableFlip:false,videoConstraints:{deviceId:{exact:camId},width:{ideal:1920},height:{ideal:1080},advanced:[{focusMode:'continuous'}]}},(txt,result)=>emit(txt,result?.result?.format?.formatName),()=>{});
    if(generation!==scanGeneration){await stop();return;}
    setCameraActive(true);armTimeout(generation);
    const v=document.querySelector('#'+readerId+' video');
    if(v){v.style.width='100%';v.style.borderRadius='12px';const reader=$('#'+readerId);if(reader)reader.onclick=refocus;const track=activeTrack();if(track)await applyFocus(track);}
    const h5Track=activeTrack();if(h5Track)h5Track.onended=()=>{if(continuous&&accepting&&generation===scanGeneration){msg('La cámara se interrumpió. Reabriendo…');setTimeout(()=>{if(accepting&&generation===scanGeneration)void start()},600)}};
    msg(continuous?'Cámara activa. Sigue escaneando; presiona «Detener» para apagarla.':'Lector alternativo activo. Encuadra el código completo; si sigue borroso, usa «Leer código desde foto».');
  };
  const start=async(manual)=>{
    if(manual)watchRestarts=0;
    await stop();last='';lastAt=0;accepting=true;
    if(continuous){
      const watchGeneration=scanGeneration;
      watchdog=setInterval(()=>{
        if(!accepting||watchGeneration!==scanGeneration)return;
        const track=activeTrack();
        const video=stream?$('#'+videoId):document.querySelector('#'+readerId+' video');
        if(track&&track.readyState==='ended'){
          if(watchRestarts>=3){msg('La cámara se apagó. Presiona «Abrir cámara» para intentarlo de nuevo.');return;}
          watchRestarts++;msg('La cámara se interrumpió. Reabriendo…');void start();return;
        }
        if(video&&video.srcObject){
          if(video.paused){video.play().catch(()=>{});return;}
          if(video.readyState>=2){
            if(video.currentTime!==watchLastTime){watchLastTime=video.currentTime;watchStallSince=0;}
            else if(!watchStallSince)watchStallSince=Date.now();
            else if(Date.now()-watchStallSince>5000){
              if(watchRestarts>=3){msg('La cámara quedó en negro. Presiona «Detener» y luego «Abrir cámara».');return;}
              watchRestarts++;watchStallSince=0;msg('La cámara quedó en negro. Reabriendo…');void start();
            }
          }
        }
      },2000);
    }
    const generation=scanGeneration,startedAt=Date.now(),formats=['qr_code','code_128','code_39','code_93','ean_13','ean_8','upc_a','upc_e','itf','codabar','data_matrix','pdf417'];
    try{
      if('BarcodeDetector' in window){
        const supported=await (window.BarcodeDetector.getSupportedFormats?window.BarcodeDetector.getSupportedFormats():formats);
        if(generation!==scanGeneration)return;
        const use=formats.filter(f=>supported.includes(f));
        const required=['qr_code','code_128','code_39','ean_13','upc_a','itf'];
        if(required.some(f=>!use.includes(f)))throw new Error('BarcodeDetector sin todos los formatos; se usa el lector alternativo');
        const det=new window.BarcodeDetector({formats:use});
        stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1920},height:{ideal:1080}},audio:false});
        if(generation!==scanGeneration){stopNative();return;}
        const v=$('#'+videoId); v.style.display='block'; v.setAttribute('playsinline',''); v.muted=true; v.srcObject=stream; await v.play();setCameraActive(true);armTimeout(generation);
        const track=stream.getVideoTracks()[0]; await applyFocus(track);
        if(track)track.onended=()=>{if(continuous&&accepting&&generation===scanGeneration){msg('La cámara se interrumpió. Reabriendo…');setTimeout(()=>{if(accepting&&generation===scanGeneration)void start()},600)}};
        v.onclick=refocus;
        timer=setInterval(async()=>{if(generation!==scanGeneration)return;if(v.paused&&stream){v.play().catch(()=>{});return;}try{const codes=await det.detect(v);for(const code of codes||[]){if(emit(code.rawValue,code.format))break;}}catch(_){}},400);
        const armFallback=()=>{
          fallbackTimer=setTimeout(async()=>{
            fallbackTimer=null;
            if(generation!==scanGeneration||!stream)return;
            if(Date.now()-Math.max(startedAt,lastAt)<(continuous?8000:5000)){armFallback();return;}
            stopNative();msg('Probando el lector alternativo para EAN/UPC/Code 39/ITF. La cámara sigue encendida…');
            try{await startHtml5(generation)}catch(e){if(generation===scanGeneration){accepting=false;clearTimeout(timeoutTimer);timeoutTimer=null;timeoutGeneration=-1;setCameraActive(false);msg('No se pudo iniciar el lector alternativo ('+(e.message||e)+'). Usa «Leer código desde foto» o escribe el código.')}}
          },2500);
        };
        armFallback();
        msg(continuous?'Cámara activa. Sigue escaneando; presiona «Detener» para apagarla.':'Cámara activa. Al leer el código, la cámara se cierra sola.');
        return;
      }
    }catch(_){stopNative();setCameraActive(false);}
    try{await startHtml5(generation)}catch(e){if(generation===scanGeneration){accepting=false;clearTimeout(timeoutTimer);timeoutTimer=null;timeoutGeneration=-1;setCameraActive(false);msg('No se pudo abrir lector ('+(e.message||e)+'). Usa HTTPS/localhost y permiso de cámara, o escribe el código.')}}
  };
  const scanImage=async file=>{
    if(!isImageFile(file))throw new Error('Selecciona una imagen válida.');
    await stop();const generation=scanGeneration;msg('Preparando la imagen del ticket…');
    const imageFile=await preparePhotoImage(file,msg);
    await loadScriptOnce(html5QrcodeURL,()=>Boolean(window.Html5Qrcode),'No se pudo cargar el lector de códigos. Comprueba tu conexión e inténtalo de nuevo.');
    if(generation!==scanGeneration)throw new Error('Lectura de la imagen cancelada.');
    if(!window.Html5Qrcode)throw new Error('Lector no disponible');
    const variants=await qrImageVariants(imageFile),reader=new window.Html5Qrcode(readerId,html5ReaderConfig());let lastReadError=null;
    try{
      for(const variant of variants){
        if(generation!==scanGeneration)throw new Error('Lectura de la imagen cancelada.');
        try{
          const result=typeof reader.scanFileV2==='function'
            ?await reader.scanFileV2(variant,false)
            :{decodedText:await reader.scanFile(variant,false)};
          const value=String(result?.decodedText||'').trim();
          if(value){
            const format=result?.result?.format?.formatName||null;
            const check=validateScannedCode(value,format);
            if(!check.ok){lastReadError=new Error(check.message);continue;}
            onCode(check.value||value,check.format);
            return check.value||value;
          }
        }catch(error){lastReadError=error;}
      }
      throw new Error(lastReadError
        ?'No se pudo leer el código de la foto. Prueba una imagen compatible, enfocada y con el código completo. Detalle: '+(lastReadError.message||'error de decodificación')
        :'No se detectó un QR ni un código de barras legible. Prueba una foto más cercana, de frente, con el código completo y buena luz.');
    }finally{await reader.clear();}
  };
  if(zoomInId){const b=$(zoomInId);if(b)b.onclick=()=>setZoom(1)}
  if(zoomOutId){const b=$(zoomOutId);if(b)b.onclick=()=>setZoom(-1)}
  return {start,stop,setZoom,scanImage};
}

const VIEWS={
async inicio(){const d=await api('/api/dashboard');$('#view').innerHTML=`<div class="grid">${[['Equipos',d.equipment],['Instalados',d.installed],['En almacén',d.warehouse],['En taller',d.repair],['Incidencias abiertas',d.open_incidents],['Bajo mínimo',d.below_min],['Valor libro',money(d.book_value_cents)]].map(x=>`<div class="card"><div>${x[0]}</div><div class="metric">${x[1]}</div></div>`).join('')}</div>`},

async escanear(){const sites=await api('/api/sites');cache.sites=sites;$('#view').innerHTML=`<div class="card"><div id="reader" style="width:100%;max-width:520px"></div><video id="cam" playsinline muted style="display:none;width:100%;max-width:520px;border-radius:12px;background:#111"></video><section id="scan-code-value" class="scan-code-value" aria-live="polite"><span>Código digitalizado</span><figure id="scan-code-preview" class="scan-code-preview"><img alt=""><figcaption>Esperando código…</figcaption></figure></section><div class="toolbar"><button type="button" id="startcam">Abrir cámara</button><button type="button" class="secondary" id="stopcam">Detener</button><button type="button" class="secondary" id="zoomout">Zoom -</button><button type="button" class="secondary" id="zoomin">Zoom +</button></div><form id="scanform"><label>Código QR o barras<input id="code" required placeholder="Escanea o escribe"></label><label>Estado destino<select id="status"><option>IN_WAREHOUSE</option><option>INSTALLED</option><option>IN_REPAIR</option></select></label><label>Sede<select id="site">${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><button>Registrar escaneo</button></form><p id="scanmsg" role="status" aria-live="polite">Soporta QR, Code 128, Code 39, EAN-13, UPC-A e ITF-14 (según navegador/dispositivo), con validación de dígito de control. También puedes teclear o usar lector USB.</p></div>`;
  $('#reader').closest('.card').classList.add('scan-workflow-card');
  $('#scanform').classList.add('scan-form');
  $('#scanmsg').classList.add('scan-help');
  $('#scanmsg').textContent='Lee imágenes JPG, PNG, WebP, AVIF, GIF, BMP, SVG, TIFF y HEIC/HEIF (algunos formatos dependen del navegador). Para un código pequeño o impreso en un ticket, usa «Leer código desde foto». También puedes escribirlo.';
  positionScanner('#reader','#cam','#startcam','#scanform',{original:true,guide:false,placeholder:false,previewSelector:'#scan-code-value'});
  showScannedCode('');
  $('#reader').closest('.scan-preview-layout').after($('#scanmsg'));
  const scanner=createScanner({readerId:'reader',videoId:'cam',msgId:'#scanmsg',zoomInId:'#zoomin',zoomOutId:'#zoomout',continuous:true,onCode:(val,format)=>{ $('#code').value=val; const m=$('#scanmsg'); if(m) m.textContent='Leído: '+val; showScannedCode(val,format,true); }});
  $('#code').addEventListener('input',()=>showScannedCode($('#code').value));
  const photoLabel=document.createElement('label'),photoInput=document.createElement('input');
  photoLabel.className='scan-image-control';photoLabel.append('Leer código desde foto');
  photoInput.type='file';photoInput.id='scan-image';photoInput.accept='image/*,.heic,.heif,.tif,.tiff,.avif,.webp,.bmp,.gif,.svg';photoLabel.append(photoInput);
  $('#startcam').parentElement.append(photoLabel);
  photoInput.onchange=async()=>{const file=photoInput.files?.[0];if(!file)return;photoInput.disabled=true;try{await scanner.scanImage(file)}catch(error){$('#scanmsg').textContent=error.message||'No se pudo leer la imagen.'}finally{photoInput.value='';photoInput.disabled=false}};
  stopScan=async()=>{await scanner.stop()}; $('#startcam').onclick=scanner.start; $('#stopcam').onclick=scanner.stop;
  $('#scanform').onsubmit=async e=>{e.preventDefault();const code=$('#code').value.trim(); if(!code){$('#scanmsg').textContent='Escribe o escanea un código.';return;} const item={code,status:$('#status').value,site_id:$('#site').value,client_event_id:uid()}; try{const d=await api('/api/scan',{method:'POST',body:JSON.stringify(item)}); $('#scanmsg').textContent=d.duplicate?'Ya estaba registrado, no se duplicó.':d.out_of_radius?'Registrado fuera de radio, queda marcado.':'Escaneo registrado.'; $('#code').value=''; showScannedCode(''); $('#code').focus(); }catch(err){ if(!navigator.onLine||err.network){const q=queue(); q.push(item); setQueue(q); $('#scanmsg').textContent='Sin conexión con el servidor: quedó en cola offline.';} else $('#scanmsg').textContent=err.message; }}; 
},

async equipos(){const [rows,products,sites,subs,clients,responsibles]=await Promise.all([api('/api/equipment'),api('/api/products'),api('/api/sites'),api('/api/sublocations'),api('/api/clients'),api('/api/responsibles')]);cache.clients=clients;const canWrite=!me||me.role!=='LECTURA';
const equipmentActions=r=>`<button type="button" class="secondary eq-detail" data-id="${esc(r.id)}">Ver detalle</button>${canWrite?`<button type="button" class="secondary eq-edit" data-id="${esc(r.id)}">Editar</button><button type="button" class="secondary eq-del" data-id="${esc(r.id)}">Borrar</button>`:''}`;
$('#view').innerHTML=`<div class="toolbar"><label>Importar CSV<input type="file" id="csv" accept=".csv"></label><button id="validate" class="secondary">Validar CSV</button><button id="confirm">Confirmar importación</button><a class="btn secondary" href="/api/equipment/template.csv">Plantilla</a><button id="export" class="secondary">Exportar CSV</button><button id="eq-new">Nuevo equipo</button></div><p id="importmsg"></p>
<div class="card"><h2>Escanear código (QR / barras)</h2><div id="eq-reader" style="width:100%;max-width:420px"></div><video id="eq-cam" playsinline muted style="display:none;width:100%;max-width:420px;border-radius:12px;background:#111"></video><div class="toolbar"><label>Destino del escaneo<select id="scan-target"><option value="code">Código equipo</option><option value="serial">Serie</option><option value="sku">Modelo (SKU)</option></select></label><button type="button" id="eq-startcam">Abrir cámara</button><button type="button" class="secondary" id="eq-stopcam">Detener</button><button type="button" class="secondary" id="eq-zoomout">Zoom -</button><button type="button" class="secondary" id="eq-zoomin">Zoom +</button><button type="button" class="secondary" id="eq-gencode">Generar código</button></div><p id="eq-scanmsg">Escanea QR o código de barras (Code 128, Code 39, EAN-13, UPC-A o ITF-14). Si a ≤15 cm sale borroso, aleja a 15-25 cm o usa Zoom +; si no hay etiqueta, usa "Generar código" o escribe manualmente.</p></div>
<form id="new" class="equipment-form"><input type="hidden" name="id" id="eq-id"><label>Código<input name="code" id="eq-code" required placeholder="Escanea, genera o escribe"></label><label>Serie<input name="serial" id="eq-serial" placeholder="Escanea o escribe (opcional)"></label><label>Modelo<select name="product_id" id="eq-product" required>${products.map(p=>`<option value="${p.id}" data-sku="${esc(p.sku)}">${esc(p.sku)} · ${esc(p.name)}</option>`).join('')}</select></label><label>Sede<select name="site_id" id="eq-site" required>${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><label>Sububicación<select name="sublocation_id" id="eq-sub" required></select></label><label>Estado<select name="status" id="eq-status"><option>IN_WAREHOUSE</option><option>INSTALLED</option><option>IN_REPAIR</option><option>RETIRED</option></select></label><label>Cliente (código obligatorio)<div class="scanrow"><input name="client_code" id="eq-client-code" required placeholder="Ej. CLI-001 o CLI-000 (depósito)" autocomplete="off"><button type="button" class="secondary" id="eq-client-pick">Buscar cliente</button></div><span id="eq-client-info" class="hint"></span></label><label>Responsable (código)<div class="scanrow"><input name="responsible_code" id="eq-responsible-code" placeholder="Ej. RESP-001 (opcional)" autocomplete="off"><button type="button" class="secondary" id="eq-responsible-pick">Buscar responsable</button></div><span id="eq-responsible-info" class="hint"></span></label><label>Notas<textarea name="notes" id="eq-notes"></textarea></label><label>Valor libro (centavos)<input name="book_value_cents" id="eq-value" type="number" min="0" value="0"></label><p id="eq-form-error" class="warn" role="alert"></p><div class="toolbar"><button type="submit" id="eq-save">Crear equipo</button><button type="button" class="secondary" id="eq-cancel" hidden>Cancelar edición</button></div></form><br>${table(rows,[['code','Código'],['serial','Serie'],['product_name','Modelo'],['site_name','Sede'],['sublocation_name','Sububicación'],['status','Estado'],['client_code','Cód. cliente'],['client_name','Cliente'],['responsible_code','Cód. responsable'],['responsible','Responsable'],['book_value_cents','Valor libro']],equipmentActions)}`;
const form=$('#new');
form.classList.remove('card');
for(const [id,className] of [['eq-code','eq-field-code'],['eq-serial','eq-field-serial'],['eq-product','eq-field-model'],['eq-site','eq-field-site'],['eq-sub','eq-field-sublocation'],['eq-status','eq-field-status'],['eq-client-code','eq-field-client'],['eq-responsible-code','eq-field-responsible'],['eq-notes','eq-field-notes'],['eq-value','eq-field-value']])form.querySelector('#'+id)?.closest('label')?.classList.add(className);
positionScanner('#eq-reader','#eq-cam','#eq-startcam','#eq-scanmsg');
const scannerCard=$('#eq-reader').closest('.card');
scannerCard.classList.add('equipment-scanner-card');
$('#eq-scanmsg').classList.add('scan-help');
form.prepend(scannerCard);
$('#equipment-form-content').replaceChildren(form);
  const scanner=createScanner({readerId:'eq-reader',videoId:'eq-cam',msgId:'#eq-scanmsg',zoomInId:'#eq-zoomin',zoomOutId:'#eq-zoomout',onCode:(val)=>{
    if($('#equipment-form-modal').hidden){resetForm();openEquipmentForm()}
    const target=$('#scan-target').value;
    if(target==='sku'){
      const sel=$('#eq-product');
      const opt=[...sel.options].find(o=>(o.dataset.sku||'').toLowerCase()===val.toLowerCase() || o.textContent.toLowerCase().includes(val.toLowerCase()));
      if(opt){ sel.value=opt.value; $('#eq-scanmsg').textContent='Leído: '+val; }
      else { $('#eq-scanmsg').textContent='Leído: '+val+'. No coincide con SKU de modelos. Elige el modelo manualmente.'; }
    } else {
      const el=target==='serial'?$('#eq-serial'):$('#eq-code');
      el.value=val; $('#eq-scanmsg').textContent='Leído: '+val; el.focus();
    }
    void scanner.stop();
  }});
  stopScan=async()=>{await scanner.stop()}; $('#eq-startcam').onclick=scanner.start; $('#eq-stopcam').onclick=scanner.stop;
  for(const [fieldId,nextId] of [['eq-code','eq-serial'],['eq-serial','eq-product']]){
    $('#'+fieldId).addEventListener('keydown',e=>{
      if(e.key!=='Enter')return;
      e.preventDefault();
      const value=e.target.value.trim();
      if(value)$('#eq-scanmsg').textContent='Leído: '+value;
      $('#'+nextId).focus();
    });
  }
  $('#eq-gencode').onclick=()=>{const v='EQ-'+Date.now().toString(36).toUpperCase(); $('#eq-code').value=v; $('#eq-scanmsg').textContent='Código generado: '+v;$('#eq-code').focus();};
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
  const updateSubs=sel=>{const sid=$('#eq-site').value;const list=subs.filter(s=>!sid||s.site_id===sid);$('#eq-sub').innerHTML=list.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('');$('#eq-sub').value=list.some(s=>s.id===sel)?sel:(list[0]?list[0].id:'');};
  stSel.onchange=()=>{const client=$('#eq-client-code');if(stSel.value==='INSTALLED'&&client.value.trim().toUpperCase()==='CLI-000')client.value='';if(stSel.value==='IN_WAREHOUSE'&&!client.value.trim())client.value='CLI-000';syncClient()};
  $('#eq-site').onchange=()=>updateSubs();
  $('#eq-client-code').oninput=syncClient;
  $('#eq-responsible-code').oninput=syncResponsible;
  updateSubs(); if(stSel.value==='IN_WAREHOUSE'){$('#eq-client-code').value='CLI-000';} syncClient(); syncResponsible();
  $('#eq-client-pick').onclick=()=>openClientModal(c=>{$('#eq-client-code').value=c.code;syncClient();});
  $('#eq-responsible-pick').onclick=()=>openResponsibleModal(r=>{$('#eq-responsible-code').value=r.code;syncResponsible();});
  const resetForm=()=>{form.reset();$('#eq-id').value='';$('#eq-form-title').textContent='Nuevo equipo';$('#eq-save').textContent='Crear equipo';$('#eq-cancel').hidden=true;$('#eq-form-error').textContent='';updateSubs();if(stSel.value==='IN_WAREHOUSE')$('#eq-client-code').value='CLI-000';syncClient();syncResponsible();};
  $('#eq-new').onclick=()=>{resetForm();openEquipmentForm();$('#eq-code').focus()};
  $('#eq-cancel').onclick=()=>{resetForm();closeEquipmentForm()};
  const editRow=r=>{
    $('#eq-id').value=r.id||'';$('#eq-form-title').textContent='Editar equipo: '+(r.code||'');$('#eq-save').textContent='Guardar cambios';$('#eq-cancel').hidden=false;
    $('#eq-code').value=r.code||'';$('#eq-serial').value=r.serial||'';$('#eq-product').value=r.product_id||'';$('#eq-site').value=r.site_id||'';updateSubs(r.sublocation_id||'');
    stSel.value=r.status||'IN_WAREHOUSE';$('#eq-client-code').value=r.client_code||'CLI-000';$('#eq-responsible-code').value=r.responsible_code||'';$('#eq-notes').value=r.notes||'';$('#eq-value').value=r.book_value_cents??0;
    $('#eq-form-error').textContent='';syncClient();syncResponsible();openEquipmentForm();$('#eq-code').focus();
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
  const upload=async confirm=>{const f=$('#csv').files[0];if(!f)return alert('Elige el CSV');const fd=new FormData();fd.append('file',f);try{const r=await fetchServer('/api/equipment/import?confirm='+confirm,{method:'POST',headers:{Authorization:'Bearer '+token},body:fd},60000);const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'No se pudo importar el CSV');$('#importmsg').textContent=`Correctos: ${d.ok}. Errores: ${(d.errors||[]).join(' | ')||'ninguno'}`;if(confirm&&d.ok)go('equipos')}catch(err){$('#importmsg').textContent=err.message}};
  $('#validate').onclick=()=>upload(false); $('#confirm').onclick=()=>upload(true);
  $('#export').onclick=async()=>{try{const r=await fetchServer('/api/equipment/export.csv',{headers:{Authorization:'Bearer '+token}},60000);if(!r.ok)throw new Error('No se pudo exportar el CSV');const a=document.createElement('a');a.href=URL.createObjectURL(await r.blob());a.download='equipos.csv';a.click()}catch(err){$('#importmsg').textContent=err.message}};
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

async catalogo(){const [sites,subs,products,clients,responsibles]=await Promise.all([api('/api/sites'),api('/api/sublocations'),api('/api/products'),api('/api/clients'),api('/api/responsibles')]);cache.clients=clients;$('#view').innerHTML=`<div class="grid"><form id="site" class="card"><h2>Sede</h2><label>Nombre<input name="name" required></label><label>Ciudad<input name="city"></label><button>Crear sede</button></form><form id="sub" class="card"><h2>Sububicación</h2><label>Sede<select name="site_id">${sites.map(s=>`<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><label>Nombre<input name="name" required></label><button>Crear sububicación</button></form><form id="prod" class="card"><h2>Modelo</h2><label>SKU<input name="sku" required></label><label>Formato del código<select name="code_format" id="prod-code-format"><option value="code128">Code 128 (interno)</option><option value="ean13">EAN-13</option><option value="upca">UPC-A</option><option value="code39">Code 39</option><option value="itf14">ITF-14</option><option value="qr">QR</option></select></label><figure id="prod-code-preview" class="scan-preview" hidden><figcaption>Código de barras (Code 128) · SKU</figcaption><img alt="Código de barras del SKU"></figure><label>Nombre<input name="name" required></label><label>Mínimo<input name="min_stock" type="number" value="0"></label><button>Crear modelo</button></form><form id="client" class="card"><h2>Cliente</h2><label>Código<input name="code" required placeholder="CLI-001"></label><label>Nombre<input name="name" required></label><label>Teléfono<input name="phone"></label><label>Correo<input name="email" type="email"></label><button>Crear cliente</button></form><form id="responsible" class="card"><h2>Responsable</h2><label>Código<input name="code" required placeholder="RESP-001"></label><label>Nombre<input name="name" required></label><label>Teléfono<input name="phone"></label><label>Correo<input name="email" type="email"></label><button>Crear responsable</button></form></div><h2>Sedes</h2>${table(sites,[['name','Sede'],['city','Ciudad']])}<h2>Sububicaciones</h2>${table(subs,[['site_name','Sede'],['name','Sububicación']])}<h2>Modelos</h2>${table(products,[['sku','SKU'],['name','Modelo'],['min_stock','Mínimo']])}<h2>Clientes</h2>${table(clients.map(c=>({...c,name:c.is_internal?c.name+' (interno, no instalar)':c.name})),[['code','Código'],['name','Nombre'],['phone','Teléfono'],['email','Correo'],['active','Activo']])}<h2>Responsables</h2>${table(responsibles,[['code','Código'],['name','Nombre'],['phone','Teléfono'],['email','Correo'],['active','Activo']])}`;
  const skuInput=$('#prod [name="sku"]'),skuFormat=$('#prod-code-format');let skuPreviewTimer;
  const renderSku=()=>{clearTimeout(skuPreviewTimer);const sku=skuInput.value.trim();if(!sku){clearCodeImage('#prod-code-preview');return}skuPreviewTimer=setTimeout(()=>renderCodeImage(sku,skuFormat.value,'#prod-code-preview'),300)};
  skuInput.oninput=renderSku;skuFormat.onchange=renderSku;
  for(const [id,path] of [['site','/api/sites'],['sub','/api/sublocations'],['prod','/api/products'],['client','/api/clients'],['responsible','/api/responsibles']])$('#'+id).onsubmit=async e=>{e.preventDefault();const o=Object.fromEntries(new FormData(e.target));delete o.code_format;if(o.min_stock)o.min_stock=Number(o.min_stock);await api(path,{method:'POST',body:JSON.stringify(o)});go('catalogo')};
},

async usuarios(){const rows=await api('/api/users');$('#view').innerHTML=`<form id="newuser" class="card"><h2>Nuevo usuario</h2><label>Nombre<input name="name" required></label><label>Correo<input name="email" type="email" required></label><label>Contraseña<input name="password" type="password" required minlength="10"></label><label>Rol<select name="role"><option>ADMIN</option><option>OPERADOR</option><option>TECNICO</option><option>LECTURA</option></select></label><button>Crear usuario</button></form><div class="card"><h2>Mi MFA</h2><button id="enroll">Generar secreto MFA</button><p id="secret"></p><label>Código<input id="mfcode"></label><button id="verify" class="secondary">Activar MFA</button></div><br>${table(rows,[['name','Nombre'],['email','Correo'],['role','Rol'],['active','Activo'],['mfa_enabled','MFA']])}`;
  $('#newuser').onsubmit=async e=>{e.preventDefault();await api('/api/users',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});go('usuarios')};
  $('#enroll').onclick=async()=>{const d=await api('/api/mfa/enroll',{method:'POST',body:'{}'});$('#secret').textContent='Secreto para tu app autenticadora: '+d.secret};
  $('#verify').onclick=async()=>{await api('/api/mfa/verify',{method:'POST',body:JSON.stringify({code:$('#mfcode').value})});alert('MFA activado')};
},

async auditoria(){const rows=await api('/api/audit');$('#view').innerHTML=table(rows,[['created_at','Fecha'],['user_email','Usuario'],['action','Acción'],['detail','Detalle'],['ip','IP']])}
};

if('serviceWorker' in navigator)navigator.serviceWorker.register('sw.js?v=20261225-servicio-no-disponible',{updateViaCache:'none'}).then(r=>r.update()).catch(()=>{});
if(token)api('/api/me').then(u=>{me=u;show()}).catch(e=>{if(e.network){$('#login-error').textContent=SERVER_DOWN_MSG;return}token='';localStorage.removeItem('si_token')});
