function managedTable(kind,rows,cols){if(!rows.length)return '<p>目前沒有資料。</p>';return '<div class="tablewrap"><table><thead><tr>'+cols.map(c=>'<th>'+esc(c[1])+'</th>').join('')+'<th>操作</th></tr></thead><tbody>'+rows.map(r=>'<tr>'+cols.map(c=>'<td>'+esc(typeof c[2]==='function'?c[2](r[c[0]]):r[c[0]])+'</td>').join('')+'<td class="record-actions"><button type="button" data-edit="'+esc(kind)+'" data-id="'+esc(r.id)+'">編輯</button> <button type="button" class="danger" data-delete="'+esc(kind)+'" data-id="'+esc(r.id)+'">刪除</button></td></tr>').join('')+'</tbody></table></div>'}
function dialog(title,body){let d=document.createElement('dialog');d.className='moto-dialog';d.innerHTML='<div class="dialog-head"><h2>'+esc(title)+'</h2><button type="button" data-close>關閉</button></div>'+body+'<p class="dialog-msg" role="status"></p>';document.body.append(d);d.querySelector('[data-close]').onclick=()=>d.close();d.addEventListener('close',()=>d.remove());d.showModal();return d}
function formValue(form){let v=Object.fromEntries(new FormData(form));for(let n of ['odometer','liters','price','amount','due_km'])if(n in v)v[n]=Number(v[n]);for(let n of ['baseline','full_tank'])if(form.elements[n])v[n]=form.elements[n].checked;return v}
function field(name,label,value,type='text',extra=''){return '<label>'+label+'<input name="'+name+'" type="'+type+'" value="'+esc(value??'')+'" '+extra+' required></label>'}
function selectField(name,label,opts,value){return '<label>'+label+'<select name="'+name+'">'+opts.map(x=>'<option '+(x===value?'selected':'')+'>'+esc(x)+'</option>').join('')+'</select></label>'}
function editRecord(kind,id){let r=data?.[kind]?.find(x=>x.id===id);if(!r)return;let f='';if(kind==='fuel'){f=field('date','日期',r.date,'date')+field('odometer','里程（km）',r.odometer,'number','min=0 step=0.1')+field('liters','加油量（L）',r.liters,'number','min=0 step=0.01')+field('price','油價',r.price_per_liter,'number','min=0 step=0.01')+'<label><input type=checkbox name=baseline '+(r.liters===0?'checked':'')+'> 起始基準</label><label><input type=checkbox name=full_tank '+(r.full_tank?'checked':'')+'> 加滿</label>'}
if(kind==='expenses')f=field('date','日期',r.date,'date')+selectField('category','類別',categories,r.category)+field('amount','金額',r.amount,'number','min=0.01 step=0.01');
if(kind==='reminders')f=selectField('type','類型',['保養里程','保險到期'],r.type)+field('label','內容',r.label)+field('due_km','保養里程',r.due_km,'number','min=0 step=1')+field('due_date','日期',r.due_date,'date');else f+='<label>備註<input name=note value="'+esc(r.note||'')+'" maxlength=500></label>';
let d=dialog('編輯紀錄','<form>'+f+'<button class="primary wide" type=submit>儲存修改</button></form>');d.querySelector('form').onsubmit=async e=>{e.preventDefault();let ok=await send('edit',{kind,id,...formValue(e.target)});if(ok)d.close();else d.querySelector('.dialog-msg').textContent=$('#status').textContent}}
document.addEventListener('click',async e=>{let b=e.target.closest('[data-edit],[data-delete]');if(!b||busy)return;if(b.dataset.edit)editRecord(b.dataset.edit,b.dataset.id);else if(confirm('確定刪除這筆紀錄？刪除後油耗及支出會重新計算。'))await send('delete',{kind:b.dataset.delete,id:b.dataset.id})});
function refreshApp(j){data=j;render();status('資料已更新',true)}
function downloadJSON(obj,name){let a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(obj,null,2)],{type:'application/json'}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
function mergeRecords(base,incoming){let out=structuredClone(base);for(let k of Object.keys(emptyRecords())){let ids=new Set(out[k].map(r=>r.id));let signature=r=>JSON.stringify(Object.keys(r).filter(x=>x!=='id').sort().map(x=>[x,r[x]]));let sigs=new Set(out[k].map(signature));for(let r of incoming[k])if(!ids.has(r.id)&&!sigs.has(signature(r))){out[k].push(r);ids.add(r.id);sigs.add(signature(r))}}out.fuel.sort((a,b)=>a.odometer-b.odometer||a.date.localeCompare(b.date));return out}
function showSync(){
let d=dialog('資料同步', '<p>不用註冊，也不用電子郵件。同步碼就是資料密鑰，請私人保存。</p><p id=syncMode></p><div class="sync-tools"><label>自訂 12 位英數同步碼（大小寫有別）<input id=createCode type=password maxlength=12 autocomplete=off placeholder="12 位，含大小寫英文字母及數字"></label><small>請勿用生日、姓名或常見密碼。建議使用自動產生。</small><button id=toggleCode type=button>顯示／隱藏輸入的同步碼</button><button id=createCustom>使用自訂碼建立</button><button id=createCloud>自動產生 12 位同步碼並建立</button><button id=showCode>顯示／複製已連接同步碼</button><button id=refreshCloud>立即同步</button><label>已有同步碼<input id=restoreCode type=password autocomplete=off maxlength="12" placeholder="輸入已建立的 12 位同步碼"></label><button id=restoreCloud>連接其他裝置的資料</button><button id=importLocal>匯入此瀏覽器舊紀錄</button><button id=backupJSON>下載 JSON 備份</button><label>從 JSON 備份匯入<input type=file id=importJSON accept=".json,application/json"></label><button id=disconnectCloud>解除此裝置連接</button></div>');
let q=x=>d.querySelector(x),msg=t=>q('.dialog-msg').textContent=t;let running=false;
function mode(){
  q('#syncMode').textContent=!configured()?'目前為本機版（雲端尚未設定）':cloudCode?(connectedShort()?'已連接個人雲端資料。若另建同步碼，會複製目前紀錄，原碼保留。':'目前連接的是舊版紀錄。請先自訂或自動建立 12 位同步碼來複製資料，完成後才可切換或解除連接。'):'本機模式，可建立同步碼或連接既有同步碼';
  for(let x of ['createCloud','createCustom','restoreCloud'])q('#'+x).disabled=!configured()||running;
  for(let x of ['refreshCloud','importLocal'])q('#'+x).disabled=!cloudCode||running;
  for(let x of ['showCode','disconnectCloud'])q('#'+x).disabled=!connectedShort()||running;
  if(cloudCode&&!connectedShort())q('#restoreCloud').disabled=true;
  for(let x of ['createCode','restoreCode','toggleCode','backupJSON','importJSON'])q('#'+x).disabled=running;
  q('[data-close]').disabled=running;
}
mode();
d.addEventListener('cancel',e=>{if(running)e.preventDefault()});
async function run(fn){
  if(running||busy){msg('目前正在處理資料，請稍候幾秒再試。');return}
  running=true;busy=true;mode();
  msg('正在連接雲端，請稍候…免費後端首次啟動可能需 50 秒以上。');
  try{await fn()}catch(e){msg(e.message)}finally{running=false;busy=false;mode()}
}
q('#toggleCode').onclick=()=>{let i=q('#createCode');i.type=i.type==='password'?'text':'password'};
async function createWith(display){
 if(!shortStrong(display))throw Error('自訂碼須為 12 位英數、包含大寫、小寫和數字，且不可使用常見或重複組合。');
 if(cloudCode&&!confirm('另建同步碼並複製目前雲端紀錄？原同步碼及原資料不刪除；兩組碼之後各自獨立，不再互相同步。')){msg('已取消，原資料未變更。');return}
 const key=await deriveCode(display);
 const s=cloudCode?await fetchRecords():load();
 let j;
 try{j=await rpc('create',key,s)}catch(e){
  if(e.status===409)throw Error('這組同步碼已存在，請換一組，或在下方輸入同步碼連接既有紀錄。沒有覆蓋原資料。');
  throw e;
 }
 rememberCode(key,display);refreshApp(acceptCloud(j));q('#createCode').value='';
 msg('已建立！請按「顯示／複製已連接同步碼」保存 12 位碼。');
}
q('#createCloud').onclick=()=>run(async()=>{let c=autoCode();q('#createCode').value=c;await createWith(c)});
q('#createCustom').onclick=()=>run(async()=>await createWith(q('#createCode').value.trim()));
q('#showCode').onclick=()=>{if(!connectedShort()){msg('請先建立 12 位同步碼轉移紀錄。');return}let current=visibleCode();let p=dialog('私人同步碼','<p>請保存此碼；知道此碼的人可以讀寫你的紀錄。大小寫有別。</p><textarea readonly rows=3>'+esc(current)+'</textarea><button id=copyCode>複製同步碼</button>');p.querySelector('#copyCode').onclick=async()=>{try{await navigator.clipboard.writeText(current);p.querySelector('.dialog-msg').textContent='已複製'}catch{p.querySelector('textarea').select();p.querySelector('.dialog-msg').textContent='請手動複製'}}};
q('#refreshCloud').onclick=()=>run(async()=>{refreshApp(acceptCloud(await rpc('read',cloudCode)));msg('已取得最新雲端資料')});
q('#restoreCloud').onclick=()=>run(async()=>{
 if(cloudCode&&!connectedShort())throw Error('請先建立 12 位同步碼轉移紀錄。');
 let display=q('#restoreCode').value.trim(),c=await deriveCode(display);
 if(cloudCode&&c!==cloudCode&&!confirm('切換同步碼？原雲端資料不會刪除，請先備份目前同步碼。')){msg('已取消，原資料未變更。');return}
 let j=await rpc('read',c);rememberCode(c,display);refreshApp(acceptCloud(j));q('#restoreCode').value='';msg('已連接。此裝置舊紀錄仍保留，可選擇匯入。')
});
q('#importLocal').onclick=()=>run(async()=>{if(!confirm('將此瀏覽器舊紀錄合併到雲端？原資料不會刪除。'))return;await fetchRecords();refreshApp(await saveRecords(mergeRecords(cloudRecords,load())));msg('舊紀錄已合併')});
q('#backupJSON').onclick=()=>run(async()=>{let s=await fetchRecords();downloadJSON({format:'motolife-v2',records:s},'MotoLife_backup.json');msg('已準備備份檔（不包含同步碼）')});
q('#importJSON').onchange=()=>run(async()=>{let file=q('#importJSON').files[0];if(!file)return;if(file.size>1000000)throw Error('備份檔太大');let j=JSON.parse(await file.text()),raw=j.records||j,clean=emptyRecords();for(let k of Object.keys(clean)){if(!Array.isArray(raw[k]))throw Error('備份格式不正確');clean[k]=raw[k].map(r=>({id:typeof r.id==='string'?r.id:uid(),...validate(k,{...r,baseline:k==='fuel'&&r.liters===0,price:r.price_per_liter})}))}if(!confirm('將備份紀錄合併到目前資料？'))return;refreshApp(await saveRecords(mergeRecords(await fetchRecords(),normalize(clean))));msg('備份已合併')});
q('#disconnectCloud').onclick=()=>run(async()=>{if(!connectedShort())throw Error('請先建立 12 位同步碼轉移紀錄。');if(!confirm('解除本機連接？雲端資料不會刪除。請先保存同步碼。'))return;localStorage.removeItem(syncKey);localStorage.removeItem(displayKey);cloudCode='';cloudVersion=null;cloudRecords=null;refreshApp(snapshotLocal(load()));msg('已回到本機紀錄')})}
document.querySelector('#syncButton').onclick=showSync;
