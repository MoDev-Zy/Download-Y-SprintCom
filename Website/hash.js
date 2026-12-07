// Usage: npm run hash -- "my password"   -> prints the value to put in RADIO_HASH
const pw = process.argv[2];
if (!pw) { console.error('Usage: npm run hash -- "my password"'); process.exit(1); }
console.log(require('crypto').createHash('sha256').update(pw).digest('hex'));
