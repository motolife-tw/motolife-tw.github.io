const storeKey='motolife.records.v1', syncKey='motolife.sync.v2';
const emptyRecords=()=>({fuel:[],expenses:[],reminders:[]});
const uid=()=>crypto.randomUUID();
function normalize(s){let result={};for(const k of ['fuel','expenses','reminders']){if(!Array.isArray(s[k]))throw Error('紀錄格式錯誤');let seen=new Set();result[k]=s[k].map(r=>{let id=typeof r.id==='string'&&!seen.has(r.id)?r.id:uid();seen.add(id);return {...r,id}})}return result}
function load(){let raw=localStorage.getItem(storeKey);let s=normalize(raw?JSON.parse(raw):emptyRecords());if(raw&&JSON.stringify(s)!==raw){if(!localStorage.getItem(storeKey+'.backup'))localStorage.setItem(storeKey+'.backup',raw);localStorage.setItem(storeKey,JSON.stringify(s))}return s}
let cloudCode=localStorage.getItem(syncKey)||'', cloudVersion=null, cloudRecords=null;
const config=window.MOTOLIFE_CLOUD||{};
const configured=()=>/^https:\/\/[a-z0-9-]+\.onrender\.com$/i.test(config.url||'');
function codeValid(c){return /^[a-f0-9]{64}$/.test(c)}
// Only 12-character user input; stored legacy credentials remain usable for one-time migration.
const displayKey='motolife.sync.display.v3';
const shortAlphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
function newCode(){
  let out='';
  while(out.length<12){
    for(const b of crypto.getRandomValues(new Uint8Array(24))){
      if(b<248&&out.length<12)out+=shortAlphabet[b%62];
    }
  }
  return out;
}
function shortStrong(c){
  return /^[A-Za-z0-9]{12}$/.test(c)&&/[A-Z]/.test(c)&&/[a-z]/.test(c)&&/[0-9]/.test(c)
    &&new Set(c).size>=8&&!/(1234|4321|abcd|qwer|password|motolife|1111|0000)/i.test(c);
}
function autoCode(){let c;do{c=newCode()}while(!shortStrong(c));return c}
async function deriveCode(raw){
  const c=String(raw).trim();
  if(!/^[A-Za-z0-9]{12}$/.test(c))throw Error('請輸入 12 位英數同步碼（區分大小寫）。');
  if(!crypto.subtle)throw Error('請使用 HTTPS 網址與新版瀏覽器。');
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(c),'PBKDF2',false,['deriveBits']);
  const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:enc.encode('MotoLife/SYNC/v3/12-char'),iterations:600000,hash:'SHA-256'},key,256);
  return Array.from(new Uint8Array(bits),b=>b.toString(16).padStart(2,'0')).join('');
}
function visibleCode(){
  try{let v=JSON.parse(localStorage.getItem(displayKey)||'null');if(v&&v.key===cloudCode&&typeof v.display==='string')return v.display}catch{}
  return cloudCode;
}
function connectedShort(){return !!cloudCode&&/^[A-Za-z0-9]{12}$/.test(visibleCode())}
function rememberCode(key,display){
  localStorage.setItem(syncKey,key);
  localStorage.setItem(displayKey,JSON.stringify({key,display}));
  cloudCode=key;
}

// Wake Render on demand, not in the background. Never replay a write.
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let backendReadyAt=0, backendReadyTask=null;
const readyTTL=10*60*1000;
function apiError(message,status=0,retryable=false){
  const e=Error(message);e.status=status;e.retryable=retryable;return e;
}
async function timedFetchJSON(url, options, timeout){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeout);
  try{
    const response=await fetch(url,{...options,signal:controller.signal,cache:'no-store'});
    let json;
    try{json=await response.json()}catch{
      throw apiError('伺服器尚未就緒，請稍候再試。',response.status,true);
    }
    return {response,json};
  }catch(e){
    if(e.status!==undefined)throw e;
    throw apiError('網路連線逾時或中斷。',0,true);
  }finally{clearTimeout(timer)}
}
async function ensureBackend(){
  if(!configured())throw Error('尚未設定 FastAPI 雲端後端，請先完成部署設定。');
  if(backendReadyAt&&Date.now()-backendReadyAt<readyTTL)return;
  if(backendReadyTask)return backendReadyTask;
  backendReadyTask=(async()=>{
    for(let attempt=0;attempt<2;attempt++){
      try{
        const {response,json}=await timedFetchJSON(config.url+'/health',{method:'GET'},attempt===0?65000:25000);
        if(!response.ok||json?.status!=='ok')throw apiError('後端尚未就緒。',response.status,true);
        if(json.configured!==true)throw apiError('後端尚未完成資料庫設定，請聯絡管理者。');
        backendReadyAt=Date.now();return;
      }catch(e){
        if(!e.retryable)throw e;
        if(attempt===1)throw Error('雲端後端暫時無法連線。請確認網路，稍後按「重新連線」或「立即同步」。');
        await delay(1500);
      }
    }
  })();
  try{return await backendReadyTask}finally{backendReadyTask=null}
}
async function backend(path,body){
  const readOnly=path==='/api/sync'&&body.action==='read';
  const request={method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)};
  for(let attempt=0;attempt<(readOnly?2:1);attempt++){
    // The health check precedes the POST; failures here cannot have saved a record.
    await ensureBackend();
    try{
      const {response:r,json:j}=await timedFetchJSON(config.url+path,request,30000);
      if(!r.ok)throw apiError(typeof j.detail==='string'?j.detail:'雲端連線失敗。',r.status,r.status===408||r.status===429||r.status>=500);
      if(!j||!j.records||!Number.isInteger(j.version)||!j.dashboard)throw apiError('後端回傳格式錯誤。',r.status,true);
      backendReadyAt=Date.now();return j;
    }catch(e){
      if(!e.retryable)throw e;
      backendReadyAt=0;
      if(!readOnly){
        // A sent write could have succeeded before its response was lost.
        if(path==='/api/mutate'||body.action==='write')cloudVersion=null;
        throw Error('未能確認操作結果，系統不會自動重送。請先使用「立即同步」確認資料再操作'+(body.action==='create'?'；如建立同步碼，可用剛才的同步碼嘗試連接。':'。'));
      }
      if(attempt===1)throw Error('暫時無法讀取雲端資料。請稍後重新連線；原資料未被刪除。');
      await delay(1500);
    }
  }
}
async function rpc(action,code,records=null,version=null){if(!codeValid(code))throw Error('同步碼格式錯誤');return backend('/api/sync',{action,code,records,version})}
let cloudDashboard=null;
function acceptCloud(j){cloudRecords=normalize(j.records);cloudVersion=j.version;cloudDashboard=j.dashboard;return cloudDashboard}
async function fetchRecords(){if(!cloudCode)return load();return (acceptCloud(await rpc('read',cloudCode)),cloudRecords)}
async function saveRecords(s){if(cloudCode){if(cloudVersion===null)throw Error('請先同步資料');return acceptCloud(await rpc('write',cloudCode,s,cloudVersion))}localStorage.setItem(storeKey,JSON.stringify(s));return snapshotLocal(s)}
function snapshotLocal(s){let f=s.fuel,e=s.expenses,h=[],prev=null,l=0,m={};const month=d=>m[d.slice(0,7)]??=( {month:d.slice(0,7),'加油費':0,'其他支出':0,'總支出':0});let cost=0;for(const r of [...f].sort((a,b)=>a.odometer-b.odometer||a.date.localeCompare(b.date))){let c=r.liters*r.price_per_liter;cost+=c;month(r.date)['加油費']+=c;l+=r.liters;if(r.full_tank){if(prev!==null&&r.odometer>prev&&l>0)h.push({date:r.date,distance_km:r.odometer-prev,fuel_liters:l,km_per_liter:(r.odometer-prev)/l});prev=r.odometer;l=0}}for(const r of e){cost+=r.amount;month(r.date)['其他支出']+=r.amount}let monthly=Object.values(m).sort((a,b)=>a.month.localeCompare(b.month));for(const r of monthly)r['總支出']=r['加油費']+r['其他支出'];let odo=Math.max(0,...f.map(r=>r.odometer)),dist=f.length?odo-Math.min(...f.map(r=>r.odometer)):0;return {...s,cost,distance:dist,economy:h.at(-1)?.km_per_liter||0,per_km:dist?cost/dist:null,economy_history:h,monthly,odometer:odo}}

const categories=['保養','停車','保險','罰單','其他'];
function validDate(v){return typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!isNaN(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v}
function validate(kind,v){if(kind==='fuel'){if(!validDate(v.date)||!Number.isFinite(v.odometer)||v.odometer<0||!Number.isFinite(v.liters)||!Number.isFinite(v.price)||(!v.baseline&&(v.liters<=0||v.price<=0)))throw Error('請確認日期、里程、油量與油價');return {date:v.date,odometer:v.odometer,liters:v.baseline?0:v.liters,price_per_liter:v.baseline?0:v.price,full_tank:v.baseline||!!v.full_tank,note:v.baseline?'起始基準':String(v.note||'').slice(0,500)}}if(kind==='expenses'){if(!validDate(v.date)||!Number.isFinite(v.amount)||v.amount<=0||!categories.includes(v.category))throw Error('請確認日期、類別及金額');return {date:v.date,category:v.category,amount:v.amount,note:String(v.note||'').slice(0,500)}}if(kind==='reminders'){if(!validDate(v.due_date)||!['保養里程','保險到期'].includes(v.type)||!String(v.label||'').trim()||!Number.isInteger(v.due_km)||v.due_km<0||(v.type==='保養里程'&&!v.due_km))throw Error('請確認提醒內容與里程');return {type:v.type,label:String(v.label).slice(0,500),due_km:v.due_km,due_date:v.due_date}}throw Error('紀錄類型錯誤')}
async function localApi(url,opt){try{let k=url.split('/').pop();if(!opt){let state=await fetchRecords();return {ok:true,json:async()=>cloudCode?cloudDashboard:snapshotLocal(state)}}let v=JSON.parse(opt.body);if(cloudCode){if(cloudVersion===null)throw Error('請先同步資料');let result=acceptCloud(await backend('/api/mutate',{code:cloudCode,version:cloudVersion,action:k,value:v}));return {ok:true,json:async()=>result}}let s=load();if(k==='fuel'||k==='expense'||k==='reminder'){let kind={fuel:'fuel',expense:'expenses',reminder:'reminders'}[k];if(k==='fuel'&&((v.baseline&&s.fuel.length)||v.odometer<snapshotLocal(s).odometer))throw Error('已有基準或里程小於先前紀錄');s[kind].push({id:uid(),...validate(kind,v)})}else if(k==='edit'||k==='delete'){let kind=v.kind;if(!['fuel','expenses','reminders'].includes(kind))throw Error('錯誤類型');let i=s[kind].findIndex(r=>r.id===v.id);if(i<0)throw Error('找不到紀錄，請重新整理');if(k==='delete')s[kind].splice(i,1);else{let item=validate(kind,v);if(kind==='fuel'){let prev=s.fuel[i-1],next=s.fuel[i+1];if((prev&&item.odometer<prev.odometer)||(next&&item.odometer>next.odometer)||(v.baseline&&i!==0))throw Error('里程須介於前後紀錄之間，起始基準只能為第一筆')}s[kind][i]={id:v.id,...item}}}else throw Error('不支援的操作');let j=await saveRecords(s);return {ok:true,json:async()=>j}}catch(e){return {ok:false,json:async()=>({detail:e.message})}}}
document.addEventListener('click',e=>{let a=e.target.closest('a[href^="/api/export/"]');if(!a)return;e.preventDefault();let k=a.getAttribute('href').split('/').pop(),r=data?.[k]||[],cols={fuel:['date','odometer','liters','price_per_liter','full_tank','note'],expenses:['date','category','amount','note'],monthly:['month','加油費','其他支出','總支出'],reminders:['type','label','due_km','due_date']}[k];let q=v=>'"'+String(v??'').replace(/"/g,'""')+'"';let blob=new Blob(['\ufeff'+[cols.map(q).join(','),...r.map(x=>cols.map(c=>q(x[c])).join(','))].join('\r\n')],{type:'text/csv;charset=utf-8'});let link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download=k+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000)});
