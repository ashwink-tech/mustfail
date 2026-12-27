// A small shop admin, for the checks that are hard to trace to a response: a setting shown as a checkbox, an invoice far
// down a long list, and an order saved by a call that does not look like a save (POST, answered with 200).
const http = require('http'), fs = require('fs');
const invoices = Array.from({ length: 60 }, (_, i) => ({ id: 1000 + i, number: `INV-${String(i + 1).padStart(4, '0')}`, status: i % 2 ? 'Paid' : 'Open', total: 20.25 + i }));
const orders = [{ id: 'ord-a', item: 'Desk lamp' }];
const html = (title, body, script) => `<!doctype html><html><body><h1>${title}</h1>${body}<script>${script}</script></body></html>`;
const pages = {
  '/settings': html('Settings', '<div id="form"></div><label><input type="checkbox" id="compact" checked> Compact view</label>',
    `fetch('/api/settings').then(r=>{if(!r.ok)throw 0;return r.json()}).then(s=>{document.getElementById('form').innerHTML=
      '<p id="plan">'+s.plan+'</p><label><input type="checkbox" '+(s.emailNotifications?'checked':'')+'> Email notifications</label>'+
      '<button '+(s.features.export.enabled?'':'disabled')+'>Export data</button>'})`),
  '/invoices': html('Invoices', '<ul></ul>',
    `fetch('/api/invoices').then(r=>{if(!r.ok)throw 0;return r.json()}).then(d=>{document.querySelector('ul').innerHTML=
      d.invoices.map(i=>'<li><b>'+i.number+'</b> <i data-testid="total '+i.number+'">'+i.total.toFixed(2)+'</i></li>').join('')})`),
  // Both ways of saving here send what the page shows, so a page shown a wrong true/false would save the wrong one.
  '/privacy': html('Privacy', '<form method="post" action="/privacy"></form>',
    `fetch('/api/privacy').then(r=>{if(!r.ok)throw 0;return r.json()}).then(s=>{document.querySelector('form').innerHTML=
      '<label><input type="checkbox" name="shareUsage" '+(s.shareUsage?'checked':'')+'> Share usage</label><button>Save</button>';
      document.querySelector('input').onclick=()=>fetch('/api/privacy/toggle',{method:'POST'})})`),
  // "Order sent" shows whether or not the order was saved: the bug a test of it should catch.
  '/orders': html('Orders', '<ul></ul><button id="find">Find</button><button id="order">Order</button><p role="status"></p>',
    `const load=()=>fetch('/api/orders').then(r=>{if(!r.ok)throw 0;return r.json()}).then(d=>{document.querySelector('ul').innerHTML=
      d.orders.map(o=>'<li>'+o.item+'</li>').join('')});load();
     const say=t=>{document.querySelector('[role=status]').textContent=t},post=(u,b)=>fetch(u,{method:'POST',body:JSON.stringify(b)});
     document.getElementById('order').onclick=()=>post('/api/orders',{item:'Chair',wrap:'Gift paper'}).then(load).then(()=>say('Order sent'));
     document.getElementById('find').onclick=()=>post('/api/orders/match',{}).then(load).then(()=>say('Search done'));`),
};
http.createServer((q, s) => {
  const j = o => { s.writeHead(200, { 'content-type': 'application/json' }); s.end(JSON.stringify(o)); };
  // Every save of a setting, for test/e2e-shop.js to look at.
  if (q.method === 'POST' && q.url.includes('privacy') && process.env.SHOP_SAVES) fs.appendFileSync(process.env.SHOP_SAVES, `${q.url}\n`);
  if (q.url === '/api/privacy/toggle') return j({});
  if (q.url === '/api/privacy') return j({ shareUsage: true });
  if (pages[q.url]) { s.setHeader('content-type', 'text/html'); return s.end(pages[q.url]); }
  if (q.url === '/api/settings') return j({ plan: 'Team plan', emailNotifications: true, betaTester: true, features: { export: { enabled: true } } });
  if (q.url === '/api/invoices') return j({ invoices });
  if (q.url === '/api/orders/match') return j({ order: orders.at(-1) }); // the one every list holds, whatever other tests add
  if (q.url === '/api/orders' && q.method === 'GET') return j({ orders });
  if (q.url === '/api/orders') {
    let b = ''; q.on('data', d => { b += d; });
    return q.on('end', () => { const order = { id: `ord-${Date.now()}-${orders.length}`, item: JSON.parse(b).item }; orders.unshift(order); j({ order }); });
  }
  s.statusCode = 404; s.end();
}).listen(4131);
