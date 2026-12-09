const fs=require('fs');
const s=fs.readFileSync('Website/public/index.html','utf8');
const i=s.indexOf('class="v26-ico">');
console.log(JSON.stringify(s.slice(i, i+220)));
