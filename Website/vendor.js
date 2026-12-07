// npm run vendor  ->  downloads the map / QR libraries into public/vendor so the app works with NO internet.
// Run it ONCE while you still have internet (before the ride), then copy the whole folder to the device that runs the server.
const https = require('https'), fs = require('fs'), path = require('path');
const OUT = path.join(__dirname, 'public', 'vendor'), C = 'https://cdnjs.cloudflare.com/ajax/libs/';
const FILES = {
  'maplibre-gl.js': C + 'maplibre-gl/4.5.2/maplibre-gl.js',
  'maplibre-gl.css': C + 'maplibre-gl/4.5.2/maplibre-gl.css',
  'leaflet.min.js': C + 'leaflet/1.9.4/leaflet.min.js',
  'leaflet.min.css': C + 'leaflet/1.9.4/leaflet.min.css',
  'qrcode.min.js': C + 'qrcodejs/1.0.0/qrcode.min.js',
  'jsQR.min.js': C + 'jsqr/1.4.0/jsQR.min.js',
  'images/layers.png': C + 'leaflet/1.9.4/images/layers.png',
  'images/layers-2x.png': C + 'leaflet/1.9.4/images/layers-2x.png',
  'images/marker-icon.png': C + 'leaflet/1.9.4/images/marker-icon.png',
  'images/marker-icon-2x.png': C + 'leaflet/1.9.4/images/marker-icon-2x.png',
  'images/marker-shadow.png': C + 'leaflet/1.9.4/images/marker-shadow.png'
};
const get = (url, n = 0) => new Promise((ok, no) => https.get(url, { headers: { 'User-Agent': 'sprint-intercom' } }, r => {
  if ([301, 302, 307, 308].includes(r.statusCode) && r.headers.location && n < 5) { r.resume(); return ok(get(new URL(r.headers.location, url).href, n + 1)); }
  if (r.statusCode !== 200) { r.resume(); return no(new Error('HTTP ' + r.statusCode)); }
  const b = []; r.on('data', d => b.push(d)); r.on('end', () => ok(Buffer.concat(b)));
}).on('error', no).setTimeout(20000, function () { this.destroy(new Error('timeout')); }));
(async () => {
  let bad = 0;
  for (const [name, url] of Object.entries(FILES)) {
    try { const f = path.join(OUT, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, await get(url)); console.log('  ok   ' + name); }
    catch (e) { bad++; console.log('  FAIL ' + name + '  (' + e.message + ')'); }
  }
  console.log(bad ? '\n' + bad + ' file(s) failed - check your internet and run again.' : '\nDone. The app now loads its libraries from this server (works with no internet).');
  process.exit(bad ? 1 : 0);
})();
