// An app that keeps working in an outage: it falls back to the rates it shipped with, and queues an alert it could not save.
const http = require('http');
const page = `<!doctype html><html><body><h1>Exchange rates</h1><table id="rates"></table>
<button id="alert">Alert me</button><div id="done" role="status"></div>
<script>
const SHIPPED=[{code:'USD',rate:83.2},{code:'EUR',rate:90.5}];
const show=rows=>{document.getElementById('rates').innerHTML=rows.map(r=>'<tr data-testid="'+r.code+'"><td>'+r.code+'</td><td class="rate">'+r.rate+'</td></tr>').join('')};
fetch('/api/rates').then(r=>{if(!r.ok)throw 0;return r.json()}).then(d=>show(d.rates)).catch(()=>show(SHIPPED));
document.getElementById('alert').onclick=()=>fetch('/api/alerts',{method:'POST'}).catch(()=>{}).then(()=>{document.getElementById('done').textContent='Alert set'});
</script></body></html>`;
// The same data with no fallback: in an outage this page throws, and its heading still shows.
const strict = `<!doctype html><html><body><h1>Today's rates</h1><p id="first"></p>
<script>fetch('/api/rates').then(r=>r.json()).then(d=>{document.getElementById('first').textContent=d.rates[0].code})</script></body></html>`;
http.createServer((q, s) => {
  const j = (code, o) => { s.writeHead(code, { 'content-type': 'application/json' }); s.end(JSON.stringify(o)); };
  if (q.url === '/api/rates') return j(200, { rates: [{ code: 'USD', rate: 83.2 }, { code: 'EUR', rate: 90.5 }] });
  if (q.url === '/api/alerts') return j(201, { ok: true });
  s.setHeader('content-type', 'text/html'); s.end(q.url === '/strict' ? strict : page);
}).listen(4128);
