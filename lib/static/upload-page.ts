/** The page behind a static site's upload link, and the script the same link gives a command line. */
import { escapeHtml } from '@/lib/v2/sanitize';
import { STATIC_LIMITS } from './config';

const STYLE = `
*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f5f5f4;color:#1c1917}
main{max-width:560px;margin:0 auto;padding:40px 20px}h1{font-size:22px;margin:0 0 6px}p{margin:0 0 16px;color:#57534e}
.drop{display:block;border:2px dashed #a8a29e;border-radius:14px;background:#fff;padding:44px 20px;text-align:center;cursor:pointer}
.drop.over,.drop:focus-within{border-color:#2563eb;background:#eff6ff}.drop strong{display:block;font-size:17px}.drop span{font-size:14px;color:#78716c}
.drop.busy{pointer-events:none;opacity:.6}input[type=file]{position:absolute;width:1px;height:1px;opacity:0}
.bar{height:8px;border-radius:9px;background:#e7e5e4;overflow:hidden;margin:22px 0 8px}.bar i{display:block;height:100%;width:0;background:#2563eb;transition:width .2s}
.msg{margin-top:20px;padding:14px 16px;border-radius:10px;overflow-wrap:anywhere}.ok{background:#ecfdf5;color:#065f46}.err{background:#fef2f2;color:#991b1b}.msg p{color:inherit;margin:6px 0 0;font-size:14px}
footer{margin-top:28px;font-size:13px;color:#78716c}[hidden]{display:none!important}`;

const shell = (title: string, body: string) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escapeHtml(title)} · Keystone</title><style>${STYLE}</style></head><body><main>${body}</main></body></html>`;

export const messagePage = (title: string, message: string) => shell(title, `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>`);

export function uploadPage(opts: { siteName: string; address: string; versionNumber: number; expiresAt: Date }): string {
  const mb = (n: number) => `${n / 1024 / 1024} MB`;
  return shell(`Upload ${opts.siteName}`, `
<h1>Upload ${escapeHtml(opts.siteName)}</h1>
<p>Zip the folder that has <b>index.html</b> in it and drop it here. Files are hosted exactly as they are. Nothing goes live until version ${opts.versionNumber} is published at ${escapeHtml(opts.address)}.</p>
<label class="drop" id="drop"><input type="file" id="file" accept=".zip,application/zip">
<strong>Choose a zip or drop it here</strong><span>Up to ${STATIC_LIMITS.files.toLocaleString('en')} files, ${mb(STATIC_LIMITS.fileBytes)} per file, ${mb(STATIC_LIMITS.siteBytes)} in total</span></label>
<div id="work" hidden><div class="bar"><i id="bar"></i></div><p id="step" role="status"></p></div>
<div class="msg" id="msg" role="alert" hidden></div>
<footer>This link works until <time id="exp" datetime="${opts.expiresAt.toISOString()}">${opts.expiresAt.toISOString()}</time>. Anyone with it can upload this version, so keep it private.</footer>
<script>
(function(){
  var $=function(id){return document.getElementById(id)},link=location.pathname,drop=$('drop'),input=$('file'),busy=false;
  try{$('exp').textContent=new Date($('exp').getAttribute('datetime')).toLocaleString()}catch(e){}
  function step(text,part){$('work').hidden=false;$('step').textContent=text;$('bar').style.width=Math.round(part*100)+'%'}
  function say(ok,title,notes){$('work').hidden=true;var m=$('msg');m.className='msg '+(ok?'ok':'err');m.textContent=title;
    (notes||[]).forEach(function(n){var p=document.createElement('p');p.textContent=n;m.appendChild(p)});m.hidden=false}
  function post(body){return fetch(link,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}).then(function(r){
    return r.json().catch(function(){return{error:'The server did not answer (HTTP '+r.status+').'}}).then(function(d){if(!r.ok){var e=new Error(d.error||'Upload failed');e.known=!!d.error;e.status=r.status;throw e}return d})})}
  function put(url,blob,progress,tries){return new Promise(function(ok,no){var x=new XMLHttpRequest();x.open('PUT',url);x.setRequestHeader('Content-Type','application/octet-stream');
    x.upload.onprogress=function(e){progress(e.loaded)};x.onload=function(){x.status<300?ok():no(new Error('HTTP '+x.status))};x.onerror=function(){no(new Error('connection lost'))};x.send(blob)})
    .catch(function(e){if(tries>1)return new Promise(function(r){setTimeout(r,1500)}).then(function(){return put(url,blob,progress,tries-1)});throw new Error('The upload was interrupted ('+e.message+'). Try again.')})}
  // Unpacking can outlast the connection: ask how it went until it's decided.
  function wait(n){return new Promise(function(r){setTimeout(r,3000)}).then(function(){return fetch(link+'?status=1').then(function(r){return r.json()})}).then(function(d){
    if(d.status==='draft')return d;if(d.status==='failed')throw new Error(d.error);if(n<=0)throw new Error('This is taking too long. Try again.');return wait(n-1)})}
  function send(file){
    if(busy||!file)return;busy=true;drop.classList.add('busy');$('msg').hidden=true;step('Starting…',0);
    post({action:'start',size:file.size}).then(function(up){
      var sent=0,chain=Promise.resolve();
      up.urls.forEach(function(url,i){chain=chain.then(function(){var blob=file.slice(i*up.part_bytes,(i+1)*up.part_bytes);
        return put(url,blob,function(n){step('Uploading '+Math.round((sent+n)/1048576)+' of '+Math.round(file.size/1048576)+' MB',(sent+n)/file.size)},3).then(function(){sent+=blob.size})})});
      return chain.then(function(){step('Checking and unpacking. Keep this page open…',1);
        return post({action:'finish',upload_id:up.upload_id}).catch(function(e){if(e.known&&e.status!==409)throw e;return wait(100)})})
    }).then(function(d){drop.hidden=true;say(true,'Uploaded: '+d.files+' files, '+(Math.round(d.bytes/104857.6)/10)+' MB. It is a draft. Go back to your AI assistant to preview and publish it.',d.notes)},
      function(e){say(false,e.message||'Upload failed')}).then(function(){busy=false;drop.classList.remove('busy');input.value=''})
  }
  input.onchange=function(){send(input.files[0])};
  ['dragenter','dragover'].forEach(function(t){document.addEventListener(t,function(e){e.preventDefault();drop.classList.add('over')})});
  ['dragleave','drop'].forEach(function(t){document.addEventListener(t,function(e){e.preventDefault();drop.classList.remove('over')})});
  document.addEventListener('drop',function(e){send(e.dataTransfer.files[0])});
})();
</script>`);
}

/** `curl -fsSL "<link>?script=1" | bash -s -- site.zip`: the same steps as the page. `link` is our own URL (no quotes in it). */
export function uploadScript(link: string): string {
  return `#!/usr/bin/env bash
# Uploads a zip to Keystone. Usage: curl -fsSL '${link}?script=1' | bash -s -- site.zip
set -euo pipefail
link='${link}'
zip="\${1:-}"
[ -f "$zip" ] || { echo "Usage: … | bash -s -- site.zip (file not found: '$zip')" >&2; exit 1; }
size=$(wc -c < "$zip" | tr -d ' ')

post() { # prints the answer; fails, showing the reason, unless it is 2xx
  local out code
  out=$(curl -sS -X POST -H 'Content-Type: application/json' -d "$1" -w '\\n%{http_code}' "$link$2")
  code=\${out##*$'\\n'}
  out=\${out%$'\\n'*}
  case "$code" in 2*) printf '%s\\n' "$out" ;; *) printf 'Upload refused (%s): %s\\n' "$code" "$out" >&2; return 1 ;; esac
}

plan=$(post "{\\"action\\":\\"start\\",\\"size\\":$size}" '?format=text')
id=$(printf '%s\\n' "$plan" | sed -n 1p)
part=$(printf '%s\\n' "$plan" | sed -n 2p)
n=0
while IFS= read -r url; do
  echo "Uploading part $((n + 1))…" >&2
  dd if="$zip" bs="$part" skip="$n" count=1 2>/dev/null |
    curl -fsS --retry 3 -X PUT -H 'Content-Type: application/octet-stream' --data-binary @- -o /dev/null "$url"
  n=$((n + 1))
done < <(printf '%s\\n' "$plan" | tail -n +3)
echo 'Checking and unpacking…' >&2
post "{\\"action\\":\\"finish\\",\\"upload_id\\":\\"$id\\"}" ''
`;
}
