const fs=require('fs');
const f='Website/public/index.html';
let b=fs.readFileSync(f);
let s=b.toString('latin1'); // preserve bytes
const before=s.length;
function rep(a,b){ const n=s.split(a).length-1; if(n){s=s.split(a).join(b); console.log('ok',n,a.slice(0,20));} }
rep('Preparing your ride hub\xE2\x80\xA6?','Preparing your ride hub...');
