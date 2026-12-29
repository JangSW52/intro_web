const $ = id => document.getElementById(id);
const fieldsByKind = {
  post: ['title','date','category','summary'],
  spec: ['title','organization','category','date','updated','status','featured','short_description','tags','image','github','demo','award_link','link','link_label'],
  translation: ['title','organization','category','short_description','tags','link_label'],
  about: ['title','name','role','headline','current','school','major','location','interests','strengths','contact'],
  cv: ['name','role','email','phone','location','github','portfolio']
};
const labels = {headline:'소개 문구',current:'현재 활동',school:'학교',major:'전공',interests:'관심 분야 (쉼표 구분)',strengths:'핵심 역량 (쉼표 구분)',contact:'문의 문구',title:'제목',date:'날짜 (YYYY-MM-DD)',category:'분류',summary:'요약',organization:'기관·팀',updated:'수정일',status:'상태',featured:'대표 노출 (true/false)',short_description:'한 줄 설명',tags:'태그 (쉼표 구분)',image:'대표 이미지 경로',github:'GitHub 주소',demo:'데모 URL',award_link:'수상 링크',link:'관련 링크',link_label:'링크 이름',name:'이름',role:'직책',email:'이메일',phone:'전화번호',location:'위치',portfolio:'웹사이트'};
const today = () => new Date().toISOString().slice(0,10);
let data, tab = 'post', selected = null, baseline = '', busy = false;
function split(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) return {meta:{},body:text};
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {const i=line.indexOf(':');if(i>0)meta[line.slice(0,i).trim()]=line.slice(i+1).trim();}
  return {meta,body:text.slice(m[0].length).replace(/^\r?\n/,'')};
}
function serialize() {
  const meta = [...$('fields').querySelectorAll('input,select')].filter(el => el.value.trim() || ['cv','about'].includes(selected?.kind)).map(el => el.name + ': ' + el.value.trim()).join('\n');
  return '---\n' + meta + '\n---\n\n' + $('body').value.replace(/\s+$/,'') + '\n';
}
function dirty() {return selected && serialize() !== baseline;}
function mayLeave() {return !dirty() || confirm('저장하지 않은 변경 사항을 버릴까요?');}
function notice(text,url) {
  $('notice').replaceChildren(document.createTextNode(text));
  if(url){const link=document.createElement('a');link.href=url;link.target='_blank';link.rel='noopener';link.textContent=' · 커밋 보기 ↗';$('notice').append(link);}
}
async function api(path, payload) {
  const response = await fetch('/admin/api/' + path, {credentials:'same-origin',cache:'no-store',...(payload ? {method:'POST',headers:{'Content-Type':'application/json','X-Admin-Request':'1'},body:JSON.stringify(payload)} : {})});
  let result;try{result=await response.json();}catch{throw Error('관리자 인증 또는 서버 연결을 확인하세요.');}
  if(!response.ok){if(response.status===401)location.replace('/admin/');throw Error(result.error || '요청 실패');}
  return result;
}
function setBusy(value) {
  busy=value;
  for(const el of document.querySelectorAll('button,input,textarea,select')) if(el.id!=='theme')el.disabled=value;
}
function listItems() {
  const items = tab==='post'?data.posts:tab==='spec'?data.specs:tab==='about'?(data.about||[]):data.cv;
  $('list-title').textContent=({post:'블로그',spec:'수상·활동',cv:'CV',about:'About'})[tab];
  $('new').hidden=['cv','about'].includes(tab);
  $('items').replaceChildren();
  for(const item of items.filter(x=>(x.title+' '+x.name).toLowerCase().includes($('search').value.toLowerCase()))) {
    const b=document.createElement('button');b.type='button';b.className='item';b.textContent=item.title;
    if(selected?.name===item.name)b.classList.add('active');
    b.onclick=()=>{if(!busy&&mayLeave())open(tab,item.name);};
    $('items').append(b);
  }
}
function show(doc) {
  selected=doc;$('editor').hidden=false;$('empty').hidden=true;
  $('document-title').textContent=doc.content===null?'새 문서':'문서 편집';$('filename').textContent=doc.name;
  const isSpec=['spec','translation'].includes(doc.kind);
  $('languages').hidden=!isSpec || (doc.kind==='spec' && doc.content===null);
  $('ko').classList.toggle('active',doc.kind==='spec');$('en').classList.toggle('active',doc.kind==='translation');
  $('remove').hidden=['cv','about'].includes(doc.kind)||doc.content===null;
  const {meta,body}=split(doc.content??template(doc.kind));
  $('fields').replaceChildren();
  for(const key of new Set([...fieldsByKind[doc.kind],...Object.keys(meta)])) {
    const wrap=document.createElement('div');wrap.className='field';
    const label=document.createElement('label'),input=document.createElement('input');input.id='field-'+key;input.name=key;input.value=meta[key]??'';label.htmlFor=input.id;label.textContent=labels[key]??key;
    wrap.append(label,input);$('fields').append(wrap);
  }
  $('body').value=body;baseline=serialize();$('preview-panel').hidden=true;listItems();
}
function template(kind) {
  if(kind==='post')return '---\ntitle: \ndate: '+today()+'\ncategory: 소식\nsummary: \n---\n\n';
  if(kind==='spec')return '---\ntitle: \norganization: \ncategory: 수상\ndate: '+today()+'\nupdated: '+today()+'\nstatus: completed\nfeatured: false\n---\n\n';
  if(kind==='translation')return '---\ntitle: \ncategory: Awards\n---\n\n';
  return '---\nname: \nrole: \n---\n\n';
}
async function open(kind,name) {
  setBusy(true);
  try{const d=await api('file?'+new URLSearchParams({kind,name}));show({...d,kind,name});notice('문서를 불러왔습니다.');}catch(e){notice(e.message);}finally{setBusy(false);}
}
async function reload(force=false) {
  if(!force&&!mayLeave())return;
  setBusy(true);
  try{data=await api('list');selected=null;$('editor').hidden=true;$('empty').hidden=false;listItems();notice('GitHub 연결 완료 · 저장 시 공개 사이트에 재배포됩니다.');}catch(e){notice(e.message);}finally{setBusy(false);}
}
async function change(action) {
  if(!selected||busy)return;
  if(!confirm(action==='delete'?'이 문서를 삭제하고 공개 사이트에 반영할까요? 한국어 수상 문서를 삭제하면 영어 번역도 삭제됩니다.':'이 변경 사항을 GitHub에 커밋하고 공개 사이트에 게시할까요?'))return;
  const doc=selected;setBusy(true);
  try {
    const result=await api('change',{kind:doc.kind,name:doc.name,revision:doc.revision,action,content:serialize()});
    notice('GitHub 커밋 완료. 목록을 갱신하는 중입니다.',result.commitUrl);
    selected=null;$('editor').hidden=true;$('empty').hidden=false;
    data=await api('list');
    if(action==='save'){const updated=await api('file?'+new URLSearchParams({kind:doc.kind,name:doc.name}));show({...updated,kind:doc.kind,name:doc.name});}
    else{$('editor').hidden=true;$('empty').hidden=false;listItems();}
    notice('GitHub 커밋 완료. 실제 사이트 반영에는 배포 시간이 필요합니다.',result.commitUrl);
  }catch(e){notice(e.message+' · 충돌 시 원문을 복사한 뒤 새로고침하세요.');}finally{setBusy(false);}
}
function appendInline(parent,line) {
  const re=/(!?)\[([^\]]*)\]\(([^)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g;
  let last=0;
  for(const m of line.matchAll(re)) {
    parent.append(document.createTextNode(line.slice(last,m.index)));
    if(m[4]||m[5]){const el=document.createElement(m[4]?'strong':'code');el.textContent=m[4]||m[5];parent.append(el);}
    else {
      let url;try{url=new URL(m[3],location.origin+'/');}catch{}
      if(url&&['http:','https:'].includes(url.protocol)&&!m[1]) {
        const a=document.createElement('a');a.href=url.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=m[2];parent.append(a);
      }else if(url&&m[1]&&url.origin===location.origin&&/^\/data\/(?:posts|specs)\/img\//.test(url.pathname)){
        const img=document.createElement('img');img.src=url.href;img.alt=m[2];parent.append(img);
      }else parent.append(document.createTextNode(m[2]||m[0]));
    }
    last=m.index+m[0].length;
  }
  parent.append(document.createTextNode(line.slice(last)));
}
function preview() {
  const root=$('preview');root.replaceChildren();
  const {meta,body}=split(serialize());
  const headline=document.createElement('h1');headline.textContent=meta.name||meta.title||'';root.append(headline);
  const desc=document.createElement('p');desc.textContent=[meta.date,meta.organization,meta.role,meta.headline||meta.summary||meta.short_description].filter(Boolean).join(' · ');root.append(desc);
  let list=null,code=null;
  for(const line of body.split('\n')){
    if(line.startsWith('~~~')||line.startsWith(String.fromCharCode(96).repeat(3))){if(code){code=null;}else{code=document.createElement('pre');root.append(code);}continue;}
    if(code){code.textContent+=line+'\n';continue;}
    const bullet=line.match(/^\s*[-*]\s+(.*)$/);
    if(bullet){if(!list){list=document.createElement('ul');root.append(list);}const li=document.createElement('li');appendInline(li,bullet[1]);list.append(li);continue;}
    list=null;if(!line.trim())continue;
    if(/^---+$/.test(line.trim())){root.append(document.createElement('hr'));continue;}
    const heading=line.match(/^(#{1,6})\s+(.*)$/),el=document.createElement(heading?'h'+Math.min(heading[1].length+1,6):'p');appendInline(el,heading?heading[2]:line);root.append(el);
  }
}
document.querySelectorAll('[data-kind]').forEach(b=>b.onclick=()=>{if(!data||busy||!mayLeave())return;tab=b.dataset.kind;for(const t of document.querySelectorAll('[data-kind]'))t.setAttribute('aria-pressed',String(t===b));selected=null;$('editor').hidden=true;$('empty').hidden=false;$('search').value='';listItems();});
$('search').oninput=()=>{if(data)listItems();};
$('reload').onclick=()=>reload();
$('new').onclick=()=>{if(!data||busy||!['post','spec'].includes(tab)||!mayLeave())return;const slug=prompt('새 문서의 영문 파일명 (예: research-award)',tab==='spec'?'award-'+today():'post-'+today());if(slug===null)return;if(!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(slug)){notice('영문 소문자, 숫자, 하이픈, 밑줄만 사용하세요.');return;}if((tab==='post'?data.posts:data.specs).some(x=>x.name===slug+'.md')){notice('이미 존재하는 파일명입니다. 목록에서 선택하세요.');return;}open(tab,slug+'.md');};
$('ko').onclick=()=>{if(!busy&&selected&&selected.kind!=='spec'&&mayLeave())open('spec',selected.name);};
$('en').onclick=()=>{if(!busy&&selected&&selected.kind!=='translation'&&mayLeave())open('translation',selected.name);};
$('editor').onsubmit=e=>{e.preventDefault();change('save');};
$('editor').oninput=()=>{if(!$('preview-panel').hidden)preview();};
$('remove').onclick=()=>change('delete');
$('preview-toggle').onclick=()=>{$('preview-panel').hidden=!$('preview-panel').hidden;if(!$('preview-panel').hidden)preview();};
$('theme').onclick=()=>{const theme=document.documentElement.dataset.theme==='dark'?'light':'dark';document.documentElement.dataset.theme=theme;localStorage.setItem('theme',theme);};
document.documentElement.dataset.theme=localStorage.getItem('theme')==='dark'?'dark':'light';
addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue='';}});
$('logout').onclick=async()=>{
  if(busy||!mayLeave())return;
  setBusy(true);
  try{await api('logout',{});location.replace('/admin/');}
  catch(e){notice(e.message);setBusy(false);}
};
reload(true);
