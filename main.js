// --- Environment Setup ---
const path = require('path');

// Fallback to standard UserProfile path if process.env.LOCALAPPDATA isn't ready
const localAppData = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || 'C:\\Users\\Default', 'AppData', 'Local');

const P4ONE_BIN = path.join(localAppData, 'Programs', 'p4one', 'resources', 'extra.win', 'x64', 'p4one.exe');
const P4ONE_APP = path.join(localAppData, 'Programs', 'p4one', 'Perforce P4 One.exe');

const S = {
  docPath:'', docName:'', docFolder:'',
  statusInfo:{}, logEntries:[], activeIdx:0,
  hasChanges:false, restoreTarget:null,
  headChange:'', 
  lastPolledPath:'', lastPolledSaved:true,
  lastMTime: 0, // <-- Add this line
  polling:false, pollTimer:null,
  cliPath: P4ONE_BIN,
  appPath: P4ONE_APP,
  graphSvgHtml: '', graphLayout: null
};

let csInterface, nodeExec, nodePath, nodeFs, nodeOS;
const IS_CEP = !!(typeof window !== 'undefined' && window.cep_node);

function escHtml(s){ const d=document.createElement('div'); d.textContent=s; return d.innerHTML; }
function toast(msg, type){
 const box=document.getElementById('toast-box'), el=document.createElement('div');
 el.className='toast '+(type||'info');
 el.innerHTML='<i class="fa-solid '+(type==='error'?'fa-circle-xmark':type==='warn'?'fa-circle-exclamation':'fa-circle-check')+'"></i>'+escHtml(msg);
 box.appendChild(el); setTimeout(()=>{ if(el.parentNode) el.remove(); },3000);
}
function relTime(date){
 if(!date) return ''; const d=date instanceof Date?date:new Date(date);
 if(isNaN(d.getTime())) return '';
 const diff=Math.floor((Date.now()-d.getTime())/1000);
 if(diff<60) return 'just now'; if(diff<3600) return Math.floor(diff/60)+' min ago';
 if(diff<86400) return Math.floor(diff/3600)+'h ago'; if(diff<604800) return Math.floor(diff/86400)+'d ago';
 return d.toLocaleDateString();
}

const SCREENS=['scr-load','scr-err','scr-nows','scr-nodoc','scr-progress'];
function showScreen(id){
 SCREENS.forEach(s=>document.getElementById(s).classList.toggle('hidden',s!==id));
 document.getElementById('main-ui').classList.toggle('visible',id==='main');
}

function runCmd(args, cwd){
  return new Promise((resolve, reject)=>{
    let exe = S.cliPath;
    if(exe.includes(' ') && !exe.startsWith('"') && !exe.startsWith("'")) {
      exe = `"${exe}"`;
    }
    const finalCmd = `${exe} ${args}`;
    
    nodeExec(finalCmd, { cwd, timeout:15000, maxBuffer:512*1024 }, (err, stdout, stderr)=>{
      const exitCode = err ? err.code : 0;
      
      console.log('━━━ P4One CLI ━━━');
      console.log('CMD:', finalCmd);
      console.log('CWD:', cwd);
      console.log('EXIT CODE:', exitCode);
      console.log('STDOUT:', stdout);
      console.log('STDERR:', stderr);
      console.log('━━━━━━━━━━━━━━━');
      
      appendDebugLog(finalCmd, cwd, exitCode, stdout, stderr);
      
      if(err) {
        // FIX: p4one puts errors like "no repo found" in STDOUT, not STDERR!
        // Combine both so we can detect the text in init()
        const combined = [stderr, stdout].filter(Boolean).join('\n');
        reject(new Error(combined || err.message));
      }
      else resolve({ stdout:(stdout||'').trim(), stderr:(stderr||'').trim() });
    });
  });
}

function appendDebugLog(cmd, cwd, exitCode, stdout, stderr){
  const panel = document.getElementById('debug-log');
  if(!panel) return;
  
  const ts = new Date().toLocaleTimeString();
  const entry = document.createElement('div');
  entry.style.cssText = 'border-bottom:1px solid var(--border-sub);padding:6px 0;font-size:10px;line-height:1.5';
  
  const color = exitCode === 0 ? 'var(--success)' : 'var(--error)';
  
  entry.innerHTML = 
    '<div style="color:var(--text-3);margin-bottom:2px">' + escHtml(ts) + '</div>' +
    '<div><span style="color:var(--text-2)">CMD:</span> <span style="color:var(--text-0)">' + escHtml(cmd) + '</span></div>' +
    '<div><span style="color:var(--text-2)">CWD:</span> <span style="color:var(--text-1)">' + escHtml(cwd) + '</span></div>' +
    '<div><span style="color:var(--text-2)">EXIT:</span> <span style="color:' + color + ';font-weight:600">' + exitCode + '</span></div>' +
    (stdout ? '<div style="margin-top:3px"><span style="color:var(--text-2)">STDOUT:</span><pre style="margin:2px 0 0;padding:4px 6px;background:var(--bg-0);border-radius:3px;color:var(--text-1);white-space:pre-wrap;word-break:break-all;max-height:100px;overflow:auto">' + escHtml(stdout) + '</pre></div>' : '') +
    (stderr ? '<div style="margin-top:3px"><span style="color:var(--text-2)">STDERR:</span><pre style="margin:2px 0 0;padding:4px 6px;background:var(--bg-0);border-radius:3px;color:var(--error);white-space:pre-wrap;word-break:break-all;max-height:60px;overflow:auto">' + escHtml(stderr) + '</pre></div>' : '');
  
  panel.insertBefore(entry, panel.firstChild);
  
  // Keep only last 20 entries
  while(panel.children.length > 20) {
    panel.removeChild(panel.lastChild);
  }
}

function evalPS(expr){
 return new Promise((resolve, reject)=>{
   csInterface.evalScript(expr, (res)=>{
     if(!res||res==='EvalScript error.') reject(new Error('ExtendScript error'));
     else resolve(res.replace(/^"|"$/g,''));
   });
 });
}

function parseStatus(raw){
 const info={depotPath:'',rev:'',action:'',workspace:'',isTracked:false};
 if(!raw||!raw.trim()) return info;
 
 const lower=raw.toLowerCase();
 
 // Explicit "not tracked" signals
 if(lower.includes('no repo found')||lower.includes('runtime failure')||
    lower.includes('not a repo')||lower.includes('no workspace')||
    lower.includes('not initialized')||lower.includes('fatal:')||
    lower.includes('error:')) {
   return info;
 }
 
 // ── Git/p4one style output ──
 if(lower.includes('workdir')||lower.includes('staging area')||lower.includes('head')) {
   info.isTracked = true;
   
   // Split the output into two sections based on the second header
   const parts = raw.split(/staging area\s*<=>\s*head/i);
   const workdirSection = (parts[0] || '').toLowerCase();
   const stagingSection = (parts[1] || '').toLowerCase();
   
   // 1. Check Workdir section for unstaged changes
   if(workdirSection.includes('workdir') && !workdirSection.includes('no changes detected')) {
     info.action = 'modified';
   } 
   // 2. Check Staging section for staged changes
   else if(stagingSection.includes('staging') && !stagingSection.includes('no changes detected')) {
     info.action = 'staged';
   }
   // 3. No changes anywhere
   else {
     info.action = 'up-to-date';
   }
 }
 
 // ── Perforce-style fallback ──
 if(!info.isTracked) {
   const dm=raw.match(/(\/\/[^\s#]+)#(\d+)/m);
   if(dm){info.depotPath=dm[1];info.rev=dm[2];info.isTracked=true;}
   const am=raw.match(/-\s+(\S+)/); if(am) info.action=am[1];
   const wm=raw.match(/client\s+name:\s*(\S+)/i); if(wm) info.workspace=wm[1];
 }
 
 return info;
}

/* ── Parse p4one get versions (Human Readable Format) ── */
function parseP4OneGetVersionsHuman(raw){
 if(!raw||!raw.trim()) return [];
 const entries=[];
 const blocks=raw.split(/\n\s*\n/);
 
 for(const block of blocks){
   if(!block.trim()) continue;
   const lines=block.trim().split('\n');
   const entry={change:'',user:'',date:'',desc:'',file:'',status:'',rev:'',track:'',parent:''};
   
   for(const line of lines){
     const trimmed=line.trim();
     if(!trimmed) continue;
     
     const hashMatch=trimmed.match(/^([a-f0-9]{40,64})(?:\s*\(HEAD[^\)]*\))?(?:\s*\[([^\]]+)\])?/);
     if(hashMatch){
       entry.change=hashMatch[1];
       if(hashMatch[2]) entry.track=hashMatch[2];
       if(trimmed.includes('(HEAD')) entry.status='HEAD';
       continue;
     }
     
     // FIX: Store parent hash separately, don't overwrite description
     const parentMatch=trimmed.match(/^Parent\s+([a-f0-9.]+)/);
     if(parentMatch) entry.parent = parentMatch[1];
   }
   
   if(entry.change){
     // Read the actual message from the version file
     try {
       const filePath = nodePath.join(S.docFolder, '.p4one', 'versions', entry.change);
       if(nodeFs.existsSync(filePath)){
         const data = JSON.parse(nodeFs.readFileSync(filePath, 'utf-8'));
         entry.desc = data.message || ('Version ' + entry.change.substring(0, 8));
         entry.date = data.date ? new Date(data.date).toISOString() : '';
       }
     } catch(e) {
       if(!entry.desc) entry.desc = 'Version ' + entry.change.substring(0, 8);
     }
     entries.push(entry);
   }
 }
 return entries;
}

/* ── Read version details from .p4one/versions/<hash> ── */
function getVersionDetails(hash){
 if(!IS_CEP || !nodeFs || !nodePath) return { items: [] };
 try {
   const filePath = nodePath.join(S.docFolder, '.p4one', 'versions', hash);
   if(nodeFs.existsSync(filePath)){
     const data = JSON.parse(nodeFs.readFileSync(filePath, 'utf-8'));
     return {
       date: data.date ? new Date(data.date).toISOString() : '',
       desc: data.message || '',
       file: (data.items || []).map(item => item.path).join(', '),
       rev: (data.items && data.items.length > 0 && data.items[0].Revision) ? String(data.items[0].Revision) : '',
       items: data.items || [] // CRITICAL: Return items for safety checks
     };
   }
 } catch(e){}
 return { items: [] };
}

/* ── Get the unlocked object path for ANY version ── */
function getObjectPathForVersion(versionHash, docName){
  if(!versionHash || !IS_CEP || !nodeFs || !nodePath) return '';
  try {
    const filePath = nodePath.join(S.docFolder, '.p4one', 'versions', versionHash);
    
    if(nodeFs.existsSync(filePath)){
      const content = nodeFs.readFileSync(filePath, 'utf-8');
      const data = JSON.parse(content);
      
      const item = (data.items || []).find(i => i.path === docName);
      if(item && item.hash){
        const hash = item.hash;
        const sub1 = hash.substring(0, 2);
        const sub2 = hash.substring(2, 4);
        return nodePath.join(S.docFolder, '.p4one', 'objects', sub1, sub2, hash);
      }
    }
  } catch(e){
    console.error('Error finding object path for thumbnail:', e);
  }
  return '';
}

function parseLog(raw){
 if(!raw) return [];
 try {
   let data=JSON.parse(raw);
   if(data&&!Array.isArray(data)) data=data.changes||data.log||data.entries||data.records||[];
   if(!Array.isArray(data)) return [];
   return data.map(e=>({change:String(e.change||e.changelist||e.cl||e.id||''),user:e.user||e.author||e.owner||'',date:e.date||e.time||e.timestamp||e.modified||'',desc:e.desc||e.description||e.message||e.comment||'',file:e.file||e.path||e.fileName||e.depotFile||'',status:e.status||e.action||e.type||'',rev:e.rev||e.revision||''}));
 } catch(e){
   try { return raw.split('\n').filter(l=>l.trim()).map(l=>{const e=JSON.parse(l);return{change:String(e.change||e.id||''),user:e.user||e.author||'',date:e.date||e.time||'',desc:e.desc||e.description||'',file:e.file||e.path||'',status:e.status||'',rev:e.rev||''};}); } catch(e2){return [];}
 }
}

/* ── Native PSD Thumbnail Extractor (Zero Dependencies) ── */
function extractPsdThumbnail(buffer) {
  try {
    // Check PSD signature "8BPS"
    if (buffer.toString('ascii', 0, 4) !== '8BPS') return null;

    let offset = 26; // Skip file header

    // Skip Color Mode Data
    const colorModeLen = buffer.readUInt32BE(offset);
    offset += 4 + colorModeLen;

    // Read Image Resources Length
    const imgResLen = buffer.readUInt32BE(offset);
    offset += 4;
    const imgResEnd = offset + imgResLen;

    // Search for Thumbnail Resource (ID 1036 = 0x040C)
    while (offset < imgResEnd - 12) {
      const resSig = buffer.toString('ascii', offset, offset + 4);
      if (resSig !== '8BIM' && resSig !== '8B64') break;
      
      const resId = buffer.readUInt16BE(offset + 4);
      offset += 6; // Skip sig + id

      // Skip Pascal string name
      const nameLen = buffer.readUInt8(offset);
      offset += 1 + nameLen;
      if (offset % 2 !== 0) offset++; // Pad to even

      const resSize = buffer.readUInt32BE(offset);
      offset += 4;

      if (resId === 1036) { // Found thumbnail!
        // FIX: Skip exactly 28 bytes of the thumbnail header (format, width, height, etc.)
        // not 16. This was causing the corrupted JPEG!
        const jpgData = Buffer.from(buffer.slice(offset + 28, offset + resSize));
        return jpgData;
      }

      offset += resSize;
      if (offset % 2 !== 0) offset++; // Pad to even
    }
  } catch (e) {
    console.error('Error extracting PSD thumbnail', e);
  }
  return null;
}

/* ── Thumbnail ── */
async function loadThumbnail(versionHash){
  const img = document.getElementById('preview-img');
  const ph = document.getElementById('preview-ph');
  
  if(!img || !ph) return;
  img.style.display='none'; 
  ph.style.display='flex';
  
  if(!S.docName) return;

   const targetHash = versionHash || S.headChange;
   if(!targetHash) return;

   const objectPath = getObjectPathForVersion(targetHash, S.docName);
   
   if(objectPath && nodeFs.existsSync(objectPath)){
     try {
       const ext = objectPath.split('.').pop().toLowerCase();
       const data = nodeFs.readFileSync(objectPath);
       
       if(['psd','psb'].includes(ext)){
         appendDebugLog('[Thumbnail] Extracting natively...', '', 0, 'Size: ' + (data.length / 1024 / 1024).toFixed(2) + ' MB', '');
         
         const jpgBuffer = extractPsdThumbnail(data);
         
         if(jpgBuffer && jpgBuffer.length > 0){
           const b64 = jpgBuffer.toString('base64');
           img.src = 'data:image/jpeg;base64,' + b64; 
           img.style.display = 'block'; 
           ph.style.display = 'none'; 
           appendDebugLog('[Thumbnail] SUCCESS!', '', 0, 'JPEG size: ' + (jpgBuffer.length / 1024).toFixed(1) + ' KB', '');
           return;
         } else {
           appendDebugLog('[Thumbnail] FAIL: No thumbnail resource found.', '', 1, 'Is "Maximize PSD Compatibility" enabled in Photoshop?', '');
         }
         
       } else if(['jpg','jpeg','png','gif','bmp','webp','tif','tiff'].includes(ext)){
         const b64 = data.toString('base64');
         const mime = ext==='jpg'||ext==='jpeg'?'image/jpeg':ext==='gif'?'image/gif':ext==='bmp'?'image/bmp':ext==='webp'?'image/webp':'image/png';
         img.src='data:'+mime+';base64,'+b64; 
         img.style.display='block'; 
         ph.style.display='none';
         return;
       }
     } catch(e) { 
       appendDebugLog('[Thumbnail] PARSE CRASH', '', 1, e.message, '');
     }
   } else {
     appendDebugLog('[Thumbnail] FAIL: Path missing or file doesn\'t exist.', '', 1, 'Path: ' + (objectPath || 'EMPTY'), '');
   }
}

/* ── UI rendering ── */
function updateFileInfo(){
 const elTitle = document.getElementById('file-title');
 if(elTitle) elTitle.textContent = S.docName;
 
 const elPath = document.getElementById('file-path');
 if(elPath) elPath.textContent = S.docPath;
 
 const elType = document.getElementById('d-type');
 if(elType) elType.textContent = S.docName.split('.').pop().toUpperCase()||'—';
 
 loadThumbnail();
}

function updateStatusBanner(si){
 const card=document.getElementById('status-card'),
       dot=document.getElementById('status-dot'),
       label=document.getElementById('status-label'),
       detail=document.getElementById('status-detail'),
       commit=document.getElementById('commit-section'),
       restore=document.getElementById('restore-section');
       
 // If the HTML elements don't exist, exit safely
 if(!card||!dot||!label||!detail||!commit||!restore) return;

 const upToDate=si.action==='up-to-date'||si.action==='up to date'||!si.action;
 S.hasChanges=si.isTracked&&!upToDate;
 
 if(S.restoreTarget){ return; }
 
 if(si.isTracked&&upToDate){
   card.className='status-card ok';dot.className='status-dot ok';
   label.textContent='No Changes';detail.textContent='All changes up to date';
   commit.classList.remove('visible');restore.classList.remove('visible');
 }
 else if(S.hasChanges){
   card.className='status-card warn';dot.className='status-dot warn';
   label.textContent='Pending Changes';detail.textContent='Action: '+si.action;
   commit.classList.add('visible');restore.classList.remove('visible');
 }
 else{
   card.className='status-card ok';dot.className='status-dot ok';
   label.textContent='Tracked';detail.textContent='Workspace active';
   commit.classList.remove('visible');restore.classList.remove('visible');
 }
}

function updateDetails(si){
 const dAction = document.getElementById('d-action');
 if(dAction) dAction.textContent = si.action || '—';
 // d-ws, d-depot, d-rev, d-type elements were removed from HTML, 
 // so we skip them safely here.
}

/* ── Branch Color Generator ── */
const BRANCH_COLORS = [
  '#00c896', '#f87171', '#fbbf24', '#60a5fa', 
  '#a78bfa', '#f472b6', '#34d399', '#fb923c'
];

function getBranchColor(trackName) {
  if (!trackName) return 'var(--border)'; // Default grey if no track
  let hash = 0;
  for (let i = 0; i < trackName.length; i++) {
    hash = trackName.charCodeAt(i) + ((hash << 5) - hash);
  }
  return BRANCH_COLORS[Math.abs(hash) % BRANCH_COLORS.length];
}

/* ── Match abbreviated parent hash to full hash ── */
function findFullHash(abbreviatedHash) {
  if (!abbreviatedHash) return null;
  const parts = abbreviatedHash.split('...');
  if (parts.length === 2) {
    const prefix = parts[0];
    const suffix = parts[1];
    const match = S.logEntries.find(e => e.change.startsWith(prefix) && e.change.endsWith(suffix));
    if (match) return match.change;
  }
  const match = S.logEntries.find(e => e.change.startsWith(abbreviatedHash));
  return match ? match.change : null;
}

/* ── Fetch p4one Native Graph SVG ── */
async function fetchGraphSVG() {
  S.graphSvgHtml = '';
  S.graphLayout = null;
  
  if (!IS_CEP) return;
  
  appendDebugLog('[Graph] Fetching...', '', 0, 'Running p4one render graph', '');
  
  try {
    const result = await runCmd('render graph', S.docFolder);
    const b64 = (result.stdout || '').trim();
    
    if (!b64) {
      appendDebugLog('[Graph] Empty output', '', 1, 'p4one returned nothing', '');
      return;
    }
    
    // Decode Base64 to SVG string
    const svgString = atob(b64.replace(/\s/g, ''));
    
    // Parse the SVG
    const parser = new DOMParser();
    const doc = parser.parseFromString(svgString, 'image/svg+xml');
    
    const parseError = doc.querySelector('parsererror');
    if (parseError) {
      appendDebugLog('[Graph] Parse Error', '', 1, parseError.textContent.substring(0, 100), '');
      return;
    }
    
    const svgEl = doc.querySelector('svg');
    if (!svgEl) {
      appendDebugLog('[Graph] No SVG element', '', 1, '', '');
      return;
    }
    
    // Find circles to calculate step
    const circles = Array.from(doc.querySelectorAll('circle'));
    const primaryCircles = circles.filter(c => c.style.fill && c.style.fill !== 'none');
    primaryCircles.sort((a, b) => parseFloat(a.getAttribute('cy')) - parseFloat(b.getAttribute('cy')));
    
    const height = parseFloat(svgEl.getAttribute('height'));
    const width = parseFloat(svgEl.getAttribute('width'));
    
    if (primaryCircles.length >= 2) {
      const firstCy = parseFloat(primaryCircles[0].getAttribute('cy'));
      const lastCy = parseFloat(primaryCircles[primaryCircles.length - 1].getAttribute('cy'));
      const step = (lastCy - firstCy) / (primaryCircles.length - 1);
      
      // No flip needed! Align the top dot (firstCy) with the center of our first row (step / 2)
      const topOffset = (step / 2) - firstCy;
      
      S.graphLayout = { step, topOffset, height, width };
    } else if (primaryCircles.length === 1) {
      S.graphLayout = { step: 44, topOffset: 0, height: 44, width: width || 80 };
    } else {
      appendDebugLog('[Graph] No circles found', '', 1, '', '');
      return;
    }
    
    // Save the SVG directly (NO flipping)
    S.graphSvgHtml = svgEl.outerHTML;
    appendDebugLog('[Graph] SUCCESS', '', 0, `Step: ${S.graphLayout.step}, W: ${width}, H: ${height}`, '');
    
  } catch(e) {
    appendDebugLog('[Graph] CRASH', '', 1, e.message, '');
  }
}

/* ── Updated renderChangelog ── */
function renderChangelog(){
 const list=document.getElementById('cl-list'),countEl=document.getElementById('cl-count');
 list.innerHTML=''; const entries=S.logEntries;
 countEl.textContent=entries.length?String(entries.length):'';
 if(!entries.length){list.innerHTML='<div class="empty-cl"><i class="fa-regular fa-clock-rotate-left"></i><span>No history found</span></div>';return;}
 
 // ── Layout metrics from p4one SVG (fallback to 44px if graph failed) ──
 const ROW_H = S.graphLayout ? S.graphLayout.step : 44;
 const TOP_OFFSET = S.graphLayout ? S.graphLayout.topOffset : 0;
 const GRAPH_W = S.graphLayout ? S.graphLayout.width : 0;
 const PADDING_LEFT = GRAPH_W > 0 ? GRAPH_W + 14 : 14;
 
 // ── Inject the single native SVG absolutely on the left ──
 if (S.graphSvgHtml && S.graphLayout) {
   const svgContainer = document.createElement('div');
   svgContainer.className = 'tl-graph-container';
   // If we have a PENDING node, push the real SVG down by one row so it aligns with the committed entries
   const hasPendingNode = entries.some(e => e.isPending);
   const svgTopOffset = hasPendingNode ? TOP_OFFSET + ROW_H : TOP_OFFSET;
   
   svgContainer.style.cssText = `position:absolute; top:${svgTopOffset}px; left:0; width:${GRAPH_W}px; height:${S.graphLayout.height}px; pointer-events:none; z-index:1;`;
   svgContainer.innerHTML = S.graphSvgHtml;
   list.appendChild(svgContainer);
 }
 
 // ── Render text entries ──
 entries.forEach((entry, i) => {
   const el = document.createElement('div');
   const isHead = entry.change === S.headChange;
   el.className = 'cl-entry' + (i === S.activeIdx ? ' active' : '');
   el.style.height = ROW_H + 'px';
   el.style.paddingLeft = PADDING_LEFT + 'px';
   
   const dateObj = entry.date ? new Date(entry.date) : null;
   const timeStr = relTime(dateObj);
   const rawLabel = entry.desc ? entry.desc.split('\n')[0] : ('Version ' + (entry.change.substring(0,8) || '—'));
   const label = rawLabel.length > 24 ? rawLabel.substring(0, 24) + '…' : rawLabel;
   
   el.innerHTML = 
     '<div class="cl-body">'+
       '<div class="cl-label">'+escHtml(label)+'</div>'+
       '<div class="cl-meta">'+
         (entry.isPending ? '<span style="font-size:8px;padding:1px 4px;border-radius:3px;background:rgba(245,158,11,.15);color:#f59e0b">unsaved</span>' : '')+
         (!entry.isPending && timeStr ? '<span>'+escHtml(timeStr)+'</span>' : '')+
         (!entry.isPending && entry.change ? '<span>CL '+escHtml(entry.change.substring(0,6))+'</span>' : '')+
       '</div>'+
     '</div>';
     
   el.addEventListener('click', () => {
     S.activeIdx = i;
     document.querySelectorAll('.cl-entry').forEach((c, ci) => c.classList.toggle('active', ci === i));
     handleEntrySelect(i);
   });
   list.appendChild(el);
 });
}

/* ── SVG Graph Renderer ── */
function renderTimelineSVG(entry, isLast, isHead, laneColors) {
  let svg = `<svg class="tl-svg" viewBox="0 0 34 100" preserveAspectRatio="none">`;
  
  const dotLane = entry.lane;
  const passingLanes = entry.passingLanes || [];
  const merges = entry.merges || [];
  
  // Draw passing lanes (straight lines top to bottom)
  passingLanes.forEach(lane => {
    const x = 10 + (lane * 12);
    const color = laneColors[lane] || '#555';
    svg += `<line x1="${x}" y1="0" x2="${x}" y2="100" stroke="${color}" stroke-width="2"/>`;
  });
  
  // Draw dot lane (top to dot, dot to bottom)
  const xDot = 10 + (dotLane * 12);
  const dotColor = laneColors[dotLane] || '#00c896';
  
  // Line from top to dot
  svg += `<line x1="${xDot}" y1="0" x2="${xDot}" y2="46" stroke="${dotColor}" stroke-width="2"/>`;
  // Line from dot to bottom
  if (!isLast) {
    svg += `<line x1="${xDot}" y1="54" x2="${xDot}" y2="100" stroke="${dotColor}" stroke-width="2"/>`;
  }
  
  // Draw merges (diagonal lines curving into the dot)
  merges.forEach(merge => {
    const xFrom = 10 + (merge.from * 12);
    const xTo = 10 + (merge.to * 12);
    const mergeColor = laneColors[merge.from] || '#f59e0b';
    // Line from top down to curve start
    svg += `<line x1="${xFrom}" y1="0" x2="${xFrom}" y2="35" stroke="${mergeColor}" stroke-width="2"/>`;
    // Curve into the main dot
    svg += `<path d="M ${xFrom} 35 Q ${xFrom} 50, ${xTo} 46" stroke="${mergeColor}" stroke-width="2" fill="none"/>`;
  });
  
  // Draw Dot
  const dotFill = isHead ? dotColor : 'var(--bg-1)'; // Solid for HEAD, outline for others
  svg += `<circle cx="${xDot}" cy="50" r="4" fill="${dotFill}" stroke="${dotColor}" stroke-width="2"/>`;
  if (isHead) {
    svg += `<circle cx="${xDot}" cy="50" r="7" fill="none" stroke="${dotColor}" stroke-width="1" opacity="0.4"/>`; // Glow ring
  }
  
  svg += `</svg>`;
  return svg;
}

/* ── Timeline Entry Selection (depends on HEAD) ── */
function handleEntrySelect(idx){
 const restore=document.getElementById('restore-section');
 const commit=document.getElementById('commit-section');
 const entry=S.logEntries[idx];
 if(!entry) return;

 // ── Pre-flight check: Did this file exist in this version? ──
 const items = entry.items || [];
 const fileExisted = items.some(i => i.path === S.docName);
 
 // ── Update Preview Placeholder based on file existence ──
 const previewPhSpan = document.querySelector('#preview-ph span');
 const previewPhIcon = document.querySelector('#preview-ph i');
 
 if (!fileExisted) {
   if(previewPhSpan) previewPhSpan.textContent = 'MISSING!';
   if(previewPhIcon) previewPhIcon.className = 'fa-solid fa-file-circle-xmark'; // Icon: broken file
   document.getElementById('preview-ph').style.color = 'var(--error)'; // Make it red
 } else {
   if(previewPhSpan) previewPhSpan.textContent = 'No preview available';
   if(previewPhIcon) previewPhIcon.className = 'fa-regular fa-image'; // Icon: default image
   document.getElementById('preview-ph').style.color = ''; // Reset to default CSS color
 }

 loadThumbnail(entry.change);

 if(entry.change === S.headChange){
   S.restoreTarget=null;
   restore.classList.remove('visible');
   updateStatusBanner(S.statusInfo);
   
   // Reset preview placeholder to normal when returning to HEAD
   if(previewPhSpan) previewPhSpan.textContent = 'No preview available';
   if(previewPhIcon) previewPhIcon.className = 'fa-regular fa-image';
   document.getElementById('preview-ph').style.color = '';
 } else {
   S.restoreTarget=entry;
   
   const versionName = entry.desc || ('Version ' + entry.change.substring(0,8));
   document.getElementById('restore-desc').textContent = versionName;
   
   const warnMissing = document.getElementById('restore-warn-missing');
   const warnNormal = document.getElementById('restore-warn-normal');
   const btnRestore = document.getElementById('btn-restore');
   const btnOpenSnapshot = document.getElementById('btn-open-snapshot');
   
   if(warnMissing && warnNormal && btnRestore && btnOpenSnapshot){
     if(fileExisted){
       warnMissing.style.display = 'none';
       warnNormal.style.display = 'flex';
       btnRestore.disabled = false;
       btnOpenSnapshot.disabled = false;
     } else {
       warnMissing.style.display = 'block';
       warnNormal.style.display = 'none';
       btnRestore.disabled = true;       // BLOCK restore!
       btnOpenSnapshot.disabled = true;  // BLOCK snapshot
     }
   }
   
   restore.classList.add('visible');
   commit.classList.remove('visible');
 }
}

async function openSnapshot(){
  if(!S.restoreTarget) return;
  const entry = S.restoreTarget;
  
  if(IS_CEP){
    try {
      // 1. Find the object path for this specific file version
      const objectPath = getObjectPathForVersion(entry.change, S.docName);
      if(!objectPath || !nodeFs.existsSync(objectPath)){
        toast('Snapshot file not found in objects','error');
        return;
      }
      
      // 2. Create a temp directory
      const tempDir = nodePath.join(process.env.TEMP || 'C:\\temp', 'p4one_snapshots');
      if(!nodeFs.existsSync(tempDir)) nodeFs.mkdirSync(tempDir, {recursive: true});
      
      // 3. Create a unique filename (e.g., "plkn the movie_v2_50b251.psd")
      const ext = S.docName.split('.').pop();
      const baseName = S.docName.replace('.'+ext, '');
      const verName = entry.desc ? entry.desc.replace(/[^a-z0-9]/gi, '_').substring(0,20) : entry.change.substring(0,8);
      const tempFileName = `${baseName}_(${verName}).${ext}`;
      const tempFilePath = nodePath.join(tempDir, tempFileName);
      
      // 4. Copy the historical file to temp
      nodeFs.copyFileSync(objectPath, tempFilePath);
      
      // 5. Open it in Photoshop!
      const escaped=tempFilePath.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
      await evalPS('app.open(new File("'+escaped+'"))');
      
      toast('Snapshot opened in new document','info');
      document.getElementById('restore-section').classList.remove('visible');
      
    } catch(e){
      toast('Failed to open snapshot: '+e.message, 'error');
    }
  }
}

/* ── Restore Version ── */
async function confirmRestore(){
 if(!S.restoreTarget) return;
 
 // If restoring the PENDING node, we actually want to restore its parent (the last real commit)
 let id = S.restoreTarget.change;
 if(id === 'PENDING') {
   id = S.restoreTarget.parent; 
   if(!id) {
     toast('Cannot restore: No previous version found.','error');
     return;
   }
 }
 
 // Check unsaved changes - Warn instead of blocking!
 if(IS_CEP){
   try {
     const saved=await evalPS('app.activeDocument.saved');
     if(saved==='false'){
       // Native confirmation dialog
       if(!confirm('You have unsaved changes. Discard them and restore anyway?')) {
         return; // User clicked Cancel
       }
     }
   } catch(e){ toast('Could not check document state.','error'); return; }
 }

 const steps=['Restoring version on disk','Reloading document'];
 const pl=document.getElementById('progress-list'); pl.innerHTML='';
 document.getElementById('progress-title').textContent='Restoring Version';
 steps.forEach((s,i)=>{const div=document.createElement('div');div.className='p-step';div.dataset.step=i+1;div.innerHTML='<span class="p-step-icon"><i class="fa-regular fa-circle"></i></span>'+s;pl.appendChild(div);});
 resetProgress(); showScreen('scr-progress');

 try {
   // Step 1: Restore the version on disk
   setStepActive(1);
   if(IS_CEP){ await runCmd(' restore version '+id, S.docFolder); }
   else { await new Promise(r=>setTimeout(r,900)); }
   setStepDone(1);
   
   // Step 2: Revert in Photoshop (preserving history!)
   setStepActive(2);
   if(IS_CEP){
     try {
       // TRICK: Use suspendHistory to group the dummy layer into one clean step,
       // then trigger the true File > Revert, and finally rename the history state!
       await evalPS(`
         (function(){
           try {
             // 1. Make the document dirty, wrapping it in a custom history name
             app.activeDocument.suspendHistory("P4One Restore Trigger", "app.activeDocument.artLayers.add()");
             
             // 2. Trigger the true File > Revert (reads from disk)
             var idRvrt = charIDToTypeID("Rvrt");
             executeAction(idRvrt, undefined, DialogModes.NO);
             
             // 3. Rename the resulting "Revert" history state to something clear
             var idsetd = charIDToTypeID("setd");
             var desc1 = new ActionDescriptor();
             var ref1 = new ActionReference();
             ref1.putProperty(charIDToTypeID("Prpr"), charIDToTypeID("Nm  "));
             ref1.putEnumerated(charIDToTypeID("HstS"), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
             desc1.putReference(charIDToTypeID("null"), ref1);
             var desc2 = new ActionDescriptor();
             desc2.putString(charIDToTypeID("Nm  "), "Restored P4One Version");
             desc1.putObject(charIDToTypeID("T   "), charIDToTypeID("HstS"), desc2);
             executeAction(idsetd, desc1, DialogModes.NO);
             
           } catch(err) {
             // Fallback to DOM revert if Action Manager fails
             try { app.activeDocument.revert(); } catch(e2) {}
           }
         })()
       `);
     } catch(e) {
       appendDebugLog('[Restore] Revert script failed', '', 1, e.message, '');
     }
   } else { await new Promise(r=>setTimeout(r,500)); }
   setStepDone(2);

   S.restoreTarget=null;
   toast('Version restored. Undo history preserved!','info');
   await showMainUI();
   startPolling();
   
 } catch(err){
   const activeStep=document.querySelector('.p-step.active');
   if(activeStep) setStepError(parseInt(activeStep.dataset.step));
   toast('Restore failed: '+err.message,'error');
   setTimeout(()=>showScreen('main'),1500);
 }
}

/* ── Progress helpers ── */
function resetProgress(){document.querySelectorAll('.p-step').forEach(el=>{el.className='p-step';el.querySelector('.p-step-icon').innerHTML='<i class="fa-regular fa-circle"></i>';});}
function setStepActive(n){const el=document.querySelector('.p-step[data-step="'+n+'"]');if(!el)return;el.className='p-step active';el.querySelector('.p-step-icon').innerHTML='<i class="fa-solid fa-circle-dot" style="color:var(--accent)"></i>';}
function setStepDone(n){const el=document.querySelector('.p-step[data-step="'+n+'"]');if(!el)return;el.className='p-step done';el.querySelector('.p-step-icon').innerHTML='<i class="fa-solid fa-circle-check"></i>';}
function setStepError(n){const el=document.querySelector('.p-step[data-step="'+n+'"]');if(!el)return;el.className='p-step err';el.querySelector('.p-step-icon').innerHTML='<i class="fa-solid fa-circle-xmark"></i>';}

/* ── Workspace creation ── */
async function confirmCreate(){
 const input=document.getElementById('ws-input').value.trim(),errEl=document.getElementById('ws-err');
  // Block forbidden Windows characters: < > : " / \ | ? *
 if(/[<>:"\/\\|?*]/.test(input)){
   errEl.textContent='Cannot contain < > : " / \\ | ? *';
   return;
 }
 // Windows folders cannot end with a space or a dot
 if(input.endsWith('.') || input.endsWith(' ')){
   errEl.textContent='Cannot end with a dot or space.';
   return;
 }
 errEl.textContent='';
 
 // Stop polling so Photoshop doesn't interrupt the process when the file path changes
 stopPolling();
 
 const folderName=input;
 // Added "Including file in repo" step
 const steps=['Verifying document is saved','Creating folder','Initializing workspace','Saving PSD to new location','Removing original file','Including file in repo','Staging file','Creating v1'];
 const pl=document.getElementById('progress-list'); pl.innerHTML='';
 document.getElementById('progress-title').textContent='Creating Workspace';
 steps.forEach((s,i)=>{const div=document.createElement('div');div.className='p-step';div.dataset.step=i+1;div.innerHTML='<span class="p-step-icon"><i class="fa-regular fa-circle"></i></span>'+s;pl.appendChild(div);});
 resetProgress(); showScreen('scr-progress');
 
 const oldPath=S.docPath,oldFolder=S.docFolder;
 try {
   setStepActive(1);
   const chkForceWs = document.getElementById('chk-force-workspace');
   const forceWs = chkForceWs ? chkForceWs.checked : false;
   if (IS_CEP && !forceWs) {
     const saved = await evalPS('app.activeDocument.saved');
     if (saved === 'false') {
       setStepError(1);
       toast('Document has unsaved changes. Save first.', 'error');
       setTimeout(() => showScreen('scr-nows'), 1200);
       startPolling();
       return;
     }
   }
   if (chkForceWs) chkForceWs.checked = false;
   setStepDone(1);
   
   // Step 2: Create folder
   setStepActive(2);
   const newFolderPath=nodePath.join(oldFolder,folderName);
   if(IS_CEP){if(!nodeFs.existsSync(newFolderPath))nodeFs.mkdirSync(newFolderPath,{recursive:true});}else{await new Promise(r=>setTimeout(r,350));}
   setStepDone(2);
   
   // Step 3: Initialize workspace
   setStepActive(3);
   if(IS_CEP){
     const safePath = newFolderPath.replace(/"/g, '\\"');
     await runCmd(' create workspace "' + safePath + '"', oldFolder);
   }else{await new Promise(r=>setTimeout(r,500));}
   setStepDone(3);
   
   // Step 4: Save PSD to new location (Preserves history)
   setStepActive(4);
   const newFilePath=nodePath.join(newFolderPath,S.docName);
   if(IS_CEP){
     if(nodeFs.existsSync(newFilePath))throw new Error('File already exists at: '+newFilePath);
     const escaped=newFilePath.replace(/\\/g,'\\\\').replace(/'/g,"\\'");
     await evalPS('(function(){ var opts = new PhotoshopSaveOptions(); opts.embedColorProfile=true; opts.alphaChannels=true; opts.layers=true; opts.spotColors=true; app.activeDocument.saveAs(new File("'+escaped+'"), opts, false); })()');
     
     // Update internal tracking immediately
     S.docPath=newFilePath;
     S.docFolder=newFolderPath;
     S.lastPolledPath=newFilePath; 
     try {
       const stats = nodeFs.statSync(S.docPath);
       S.lastMTime = stats.mtimeMs;
     } catch(e) { S.lastMTime = 0; }
     
   }else{
     S.docPath=nodePath.join(newFolderPath,S.docName);
     S.docFolder=newFolderPath;
     await new Promise(r=>setTimeout(r,450));
   }
   setStepDone(4);
   
   // Step 5: Delete original file
   setStepActive(5);
   if(IS_CEP&&oldPath!==S.docPath){try{nodeFs.unlinkSync(oldPath);}catch(e){toast('Could not remove original file','warn');}}else{await new Promise(r=>setTimeout(r,200));}
   setStepDone(5);
   
   // Step 6: Include file in repo (CRITICAL for Perforce-based tracking)
   setStepActive(6);
   if(IS_CEP){await runCmd(' include "'+S.docName+'"',S.docFolder);}else{await new Promise(r=>setTimeout(r,250));}
   setStepDone(6);

   // Step 7: Stage the file
   setStepActive(7);
   if(IS_CEP){await runCmd(' stage "'+S.docName+'"',S.docFolder);}else{await new Promise(r=>setTimeout(r,350));}
   setStepDone(7);

   // Step 8: Automatically create the first version "v1"
   // NOTE: Use double quotes "" for Windows CMD, single quotes '' are treated literally
   setStepActive(8);
   if(IS_CEP){await runCmd(' create version -m "v1"',S.docFolder);}else{await new Promise(r=>setTimeout(r,500));}
   setStepDone(8);
   
   toast('Workspace created successfully','info');
   await showMainUI(); 
   startPolling(); // Resume polling now that everything is done
   
 } catch(err){
   const activeStep=document.querySelector('.p-step.active');if(activeStep)setStepError(parseInt(activeStep.dataset.step));
   toast('Failed: '+err.message,'error');
   if(IS_CEP&&S.docPath!==oldPath){try{const currentPath=await evalPS('app.activeDocument.fullName.fsName');if(currentPath)S.docPath=currentPath;S.docFolder=nodePath.dirname(S.docPath);}catch(e){}}
   setTimeout(()=>showScreen('scr-nows'),1800);
   startPolling(); // Resume polling even on failure
 }
}

/* ── Main UI ── */
async function showMainUI(){
 // Safely update text elements (some might have been removed from HTML)
 const elTitle = document.getElementById('file-title');
 if(elTitle) elTitle.textContent = S.docName;
 
 const elPath = document.getElementById('file-path');
 if(elPath) elPath.textContent = S.docPath;
 
 const elType = document.getElementById('d-type');
 if(elType) elType.textContent = S.docName.split('.').pop().toUpperCase()||'—';

 if(IS_CEP){
   try{const result=await runCmd(' stat',S.docFolder);S.statusInfo=parseStatus(result.stdout);updateStatusBanner(S.statusInfo);updateDetails(S.statusInfo);}
   catch(e){updateStatusBanner({isTracked:true,action:'up-to-date'});updateDetails({});}
   
   try {
     const stats = nodeFs.statSync(S.docPath);
     S.lastMTime = stats.mtimeMs;
   } catch(e) { S.lastMTime = 0; }
   
 } else {
   const si={isTracked:true,action:'up-to-date',workspace:'tuka-mac',depotPath:'//depot/projects/aroma-lekor/...',rev:'5'};
   S.statusInfo=si;updateStatusBanner(si);updateDetails(si);
 }
 showScreen('main'); 
 await loadChangelog(); // This sets S.headChange AND triggers loadThumbnail()
}

/* ── Load changelog + head ── */
async function loadChangelog(){
  try{
    const result=await runCmd(' get versions',S.docFolder);
    const parsed=parseP4OneGetVersionsHuman(result.stdout);
    
    S.logEntries = parsed.map(h => {
      const details = getVersionDetails(h.change);
      return {
        change: h.change,
        user: '', 
        date: h.date || '',
        desc: h.desc || '',
        file: details.file || '',
        status: h.status || '',
        rev: details.rev || '',
        track: h.track || '',
        parent: h.parent || '',
        items: details.items || []
      };
    });
    
  }catch(e){
    S.logEntries=[];
  }
  
  const headEntry = S.logEntries.find(e => e.status && e.status.toLowerCase().includes('head'));
  S.headChange = headEntry ? headEntry.change : (S.logEntries.length ? S.logEntries[0].change : '');

 // ── Inject "Unsaved Changes" placeholder if there are pending changes ──
 if(S.hasChanges){
   const hasPending = S.logEntries.some(entry => entry.change === 'PENDING');
   if(!hasPending){
     S.logEntries.unshift({
       change: 'PENDING',
       desc: 'Unsaved Changes',
       date: new Date().toISOString(),
       lane: 0,
       parent: S.headChange, // Points to the last real commit
       items: [], 
       status: 'HEAD',
       isPending: true
     });
   }
   S.headChange = 'PENDING';
 }

 const headIdx=S.logEntries.findIndex(e=>e.change===S.headChange);
 S.activeIdx=headIdx>=0?headIdx:0;
 S.restoreTarget=null;
 document.getElementById('restore-section').classList.remove('visible');
 
 // Fetch graph, with safety fallback
 try {
   await fetchGraphSVG(); 
 } catch(e) {
   console.error('Graph fetch failed', e);
 }
 
 renderChangelog();
 loadThumbnail();
}

/* ── Version creation ── */
async function createVersion(){
 const msgInput=document.getElementById('commit-msg'),
       btn=document.getElementById('btn-commit'),
       chkForce=document.getElementById('chk-force-commit'),
       msg=msgInput.value.trim();
       
 if(!msg){toast('Please enter a description','warn');msgInput.focus();return;}
 
 const forceCommit = chkForce ? chkForce.checked : false;
 btn.disabled=true;btn.textContent='Creating…';
 
 try{
   if(IS_CEP){
     // 1. If Force Commit is NOT checked, verify and save the active document first
     if(!forceCommit){
       const saved = await evalPS('app.activeDocument.saved');
       if(saved === 'false'){
         await evalPS('app.activeDocument.save()');
       }
     }

     // 2. Automatically stage the current disk file
     await runCmd(' stage "'+S.docName+'"',S.docFolder);
     
     // 3. Create the version metadata entry
     const safeMsg=msg.replace(/"/g,'\\"');
     await runCmd(' create version -m "'+safeMsg+'"',S.docFolder);
   }
   else{
     await new Promise(r=>setTimeout(r,800));
     const newChange=String(12848+Math.floor(Math.random()*100));
     S.logEntries.unshift({change:newChange,user:'tuka',date:new Date().toISOString(),desc:msg,file:S.docName,status:'submitted',rev:String(S.logEntries.length+1)});
     S.headChange=newChange;
   }
   
   toast('Version created','info');
   msgInput.value='';
   if(chkForce) chkForce.checked = false; // Reset checkbox state after commit
   await refreshAll();
 }catch(e){
   toast('Failed: '+e.message,'error');
 }
 finally{
   btn.disabled=false;
   btn.textContent='Create Version';
 }
}

/* ── Refresh ── */
async function refreshAll(){
 const btn=document.getElementById('btn-refresh');
 if(btn) btn.classList.add('spinning');
 
 try{
   const mainUI = document.getElementById('main-ui');
   
   // If we aren't on the main UI, just re-initialize the app entirely
   if(!mainUI.classList.contains('visible')){
     await init();
   } else {
     // If we are on the main UI, just reload the main UI data
     await showMainUI();
   }
 } catch(e){
   toast('Refresh failed: '+e.message, 'error');
 } finally {
   // Always remove spinning state when done
   if(btn) btn.classList.remove('spinning');
 }
}

/* ── Open P4 One App ── */
function openP4OneApp(){
 let exePath=S.appPath || P4ONE_APP;
 if(!exePath){
   try{const localAppData=process.env.LOCALAPPDATA||'';if(localAppData)exePath=nodePath.join(localAppData,'Programs','p4one','Perforce P4 One.exe');}catch(e){}
 }
 if(!exePath) exePath='Perforce P4 One.exe';
 
 // Quote paths with spaces for Windows execution
 if(exePath.includes(' ') && !exePath.startsWith('"')) {
   exePath = `"${exePath}"`;
 }
 
 try{nodeExec(exePath,(err)=>{if(err)toast('Could not open P4 One app','error');});}catch(e){toast('Could not open P4 One app','error');}
}

/* ── Settings ── */
function toggleSettings(){document.getElementById('settings-panel').classList.toggle('open');}
function loadSettings(){
 try{
   // Use P4ONE_BIN and P4ONE_APP as defaults instead of 'p4one'
   S.cliPath=localStorage.getItem('p4one_cli')||P4ONE_BIN;
   S.appPath=localStorage.getItem('p4one_app')||P4ONE_APP;
 }catch(e){}
 document.getElementById('set-cli').value=S.cliPath;
 document.getElementById('set-app').value=S.appPath;
}
function saveSettings(){
 S.cliPath=document.getElementById('set-cli').value.trim()||P4ONE_BIN;
 S.appPath=document.getElementById('set-app').value.trim()||P4ONE_APP;
 try{localStorage.setItem('p4one_cli',S.cliPath);localStorage.setItem('p4one_app',S.appPath);}catch(e){}
 toast('Settings saved','info');toggleSettings();
}

/* ── Document polling ── */
function startPolling(){if(S.polling)return;S.polling=true;S.pollTimer=setInterval(pollDocument,2000);}
function stopPolling(){S.polling=false;if(S.pollTimer){clearInterval(S.pollTimer);S.pollTimer=null;}}
async function pollDocument(){
 if(!IS_CEP)return;
 try{
   const result=await evalPS('(function(){ try { return app.activeDocument.fullName.fsName + "|||" + app.activeDocument.saved; } catch(e) { return "NO_DOC"; } })()');
   if(result==='NO_DOC'){if(S.lastPolledPath!==''){S.lastPolledPath='';S.lastPolledSaved=true;stopPolling();showScreen('scr-nodoc');}return;}
   const[path,savedStr]=result.split('|||');
   
   // Check if user switched documents
   if(path!==S.lastPolledPath&&S.lastPolledPath!==''){
     S.lastPolledPath=path;
     S.lastPolledSaved=savedStr==='true';
     stopPolling();
     init();
     return;
   }
   if(!S.lastPolledPath){
     S.lastPolledPath=path;
     S.lastPolledSaved=savedStr==='true';
     return;
   }

   // ── KEY FIX: Check file modification time for instant save detection ──
   try {
     const stats = nodeFs.statSync(S.docPath);
     const currentMTime = stats.mtimeMs;
     
     if(currentMTime > S.lastMTime) {
       // File modification time changed = User just saved!
       S.lastMTime = currentMTime;
       
       // Run p4one stat/status to detect changes
       try{
         const statusResult=await runCmd(' stat',S.docFolder);
         S.statusInfo=parseStatus(statusResult.stdout);
         updateStatusBanner(S.statusInfo);
         updateDetails(S.statusInfo);
       }catch(e){}
     }
   } catch(e){ /* File might be temporarily locked by PS during save, ignore */ }

 }catch(e){}
}

/* ── Init ── */
async function init(){
 showScreen('scr-load');loadSettings();
 if(IS_CEP){
   try{csInterface=new CSInterface();nodeExec=window.cep_node.require('child_process').exec;nodePath=window.cep_node.require('path');nodeFs=window.cep_node.require('fs');nodeOS=window.cep_node.require('os');}
   catch(e){showError('CEP runtime error: '+e.message);return;}
 }
 try{
   let filePath;try{filePath=await evalPS('app.activeDocument.fullName.fsName');}catch(e){showScreen('scr-nodoc');return;}
   if(!filePath){showScreen('scr-nodoc');return;}
   S.docPath=filePath;S.docName=nodePath.basename(filePath);S.docFolder=nodePath.dirname(filePath);S.lastPolledPath=filePath;
   
   let statusResult;
   try{
     statusResult=await runCmd(' status',S.docFolder);
   }catch(err){
     const errMsg=(err.message||'').toLowerCase();
     // FIX: Now that runCmd includes stdout, this will match
     if(errMsg.includes('no repo found')||errMsg.includes('runtime failure')||
        errMsg.includes('not a repo')||errMsg.includes('no workspace')||
        errMsg.includes('not initialized')){
       showScreen('scr-nows');
       startPolling();
       return;
     }
     showError(err.message);
     return;
   }
   
   const statusInfo=parseStatus(statusResult.stdout);
   
   if(statusInfo.isTracked){await showMainUI();startPolling();}
   else{showScreen('scr-nows');startPolling();}
 }catch(err){showError(err.message);}
}

function showError(msg){document.getElementById('err-msg').textContent=msg;showScreen('scr-err');}

/* -- Debug -- */
function toggleDebugPanel(){
  const panel = document.getElementById('debug-panel');
  if(!panel) return;
  if(panel.style.display === 'none'){
    panel.style.display = 'flex';
  } else {
    panel.style.display = 'none';
  }
}

document.addEventListener('keydown',(e)=>{
 if(e.key==='Enter'&&document.activeElement===document.getElementById('ws-input'))confirmCreate();
 if(e.key==='Enter'&&document.activeElement===document.getElementById('commit-msg'))createVersion();
});

function registerCSEvents(){
 if(!IS_CEP)return;
 try{csInterface.addEventListener('com.adobe.csxs.events.DocumentChanged',()=>{setTimeout(()=>{if(S.polling)pollDocument();},300);});}catch(e){}
}

window.addEventListener('DOMContentLoaded',()=>{init();if(IS_CEP)registerCSEvents();});