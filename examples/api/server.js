// A small task API, for tests that call it with Playwright's `request` and open no browser.
const http = require('http');
let next = 3;
const tasks = [{ id: 1, title: 'Buy milk', done: false, points: 3 }, { id: 2, title: 'Pay rent', done: true, points: 5 }];
// Orders name their id in one lowercase word, as many APIs do, and are many enough for a wrong id to be another's.
const orders = Array.from({ length: 20 }, (_, i) => ({ orderid: i + 1, customer: `Customer ${i + 1}` }));
let nextOrder = 21;
// Invoices have a number and no id. Numbers 21 to 27 are free, so a new number + 7 is somebody else's.
const invoices = new Set(Array.from({ length: 90 }, (_, i) => i + 1).filter(n => n <= 20 || n >= 28));
const firstInvoices = [...invoices], customers = new Map();
// Notes go by a slug of random letters: nothing in it says that it is an id. One tag is called "api", as the first part
// of every path is.
const letters = () => Array.from({ length: 11 }, () => 'abcdefghijklmnopqrstuvwxyz'[Math.floor(Math.random() * 26)]).join('');
const notes = [{ slug: 'first-note', text: 'Bring cake', tag: 'api' }], slugs = new Set(); // every slug ever given out
// What mustfail.config.json corrects. Seats are deleted by a field called `position`; 21 to 27 are free, as with invoices.
// The page shows the seat of one customer, so nothing in the answer tells that 28 is taken.
const seats = new Map(Array.from({ length: 90 }, (_, i) => [i + 1, 'Somebody else']).filter(([n]) => n <= 20 || n >= 28)), firstSeats = [...seats.keys()];
const sessions = [];
let strays = 0; // deletes by a wrong id: what a test's cleanup would do if a fault changed the id of the task it made

// The newest first, each with a button that deletes it by its number.
const INVOICES = `<h1>Invoices</h1><ul></ul><script>fetch("/api/invoices").then(r=>r.json()).then(rows=>{for(const row of rows){
  const li=document.createElement("li"),number=document.createElement("b"),button=document.createElement("button");
  number.textContent=row.number;button.textContent="Delete";button.onclick=()=>fetch("/api/invoices?number="+row.number,{method:"DELETE"}).then(()=>li.remove());
  li.append(row.customer+" ",number,button);document.querySelector("ul").append(li)}})</script>`;

const SEATS = INVOICES.replace('Invoices', 'Seats').replace('fetch("/api/invoices")', 'fetch("/api/seats"+location.search)').replaceAll('/api/invoices', '/api/seats').replaceAll('?number=', '?position=').replaceAll('row.number', 'row.position');
const SEARCH = `<h1>Search</h1><ul></ul><script>fetch("/api/search",{method:"POST",body:JSON.stringify({text:"milk"})}).then(r=>r.json()).then(d=>{for(const t of d.found){
  const li=document.createElement("li");li.textContent=t.title;document.querySelector("ul").append(li)}})</script>`;
const TRAINING = `<h1>Training</h1><button>Book</button><p></p><script>document.querySelector("button").onclick=()=>{
  fetch("/api/sessions",{method:"POST",body:"{}"}).catch(()=>{});document.querySelector("p").textContent="Thank you"}</script>`;

http.createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body === undefined ? undefined : JSON.stringify(body)); };
  let text = '';
  req.on('data', d => { text += d; }).on('end', () => {
    const { pathname } = new URL(req.url, 'http://localhost'), id = Number((/^\/api\/tasks\/(-?\w+)$/.exec(pathname) || [])[1]);
    const at = tasks.findIndex(t => t.id === id);
    if (pathname === '/api/stats') return send(200, { titles: tasks.map(t => t.title), strays, firstOrders: orders.filter(o => o.orderid <= 20).length, lostInvoices: firstInvoices.filter(n => !invoices.has(n)), firstNote: notes.some(n => n.slug === 'first-note'), lostSeats: firstSeats.filter(n => !seats.has(n)) });
    if (pathname === '/api/tasks' && req.method === 'GET') return send(200, { tasks, total: tasks.length, page: 1, hasMore: false });
    if (pathname === '/api/tasks' && req.method === 'POST') {
      const { title, points = 1 } = JSON.parse(text || '{}');
      if (!title) return send(422, { error: 'title is required' });
      const task = { id: next++, title, done: false, points };
      tasks.push(task);
      return send(201, task);
    }
    if (pathname.startsWith('/api/tasks/')) {
      if (at < 0) { if (req.method === 'DELETE' && !pathname.endsWith('/undefined')) strays++; return send(404, { error: 'no such task' }); }
      if (req.method === 'DELETE') { tasks.splice(at, 1); return send(204); }
      if (req.method === 'PATCH') Object.assign(tasks[at], JSON.parse(text));
      return send(200, tasks[at]);
    }
    if (pathname === '/api/orders' && req.method === 'GET') return send(200, orders.map(o => ({ orderid: o.orderid })));
    if (pathname === '/api/orders' && req.method === 'POST') {
      const order = { orderid: nextOrder++, customer: JSON.parse(text).customer };
      orders.push(order);
      return send(200, order);
    }
    if (pathname.startsWith('/api/orders/')) {
      const i = orders.findIndex(o => String(o.orderid) === pathname.split('/')[3]);
      if (i < 0) { if (req.method === 'DELETE' && !pathname.endsWith('/undefined')) strays++; return send(404, { error: 'no such order' }); }
      if (req.method === 'DELETE') { orders.splice(i, 1); return send(204); }
      return send(200, orders[i]);
    }
    if (pathname === '/api/tags') return send(200, { tags: [...new Set(notes.map(n => n.tag))] });
    if (pathname === '/api/notes' && req.method === 'GET') return send(200, { notes });
    if (pathname === '/api/notes' && req.method === 'POST') {
      const { text: note, tag = 'home' } = JSON.parse(text);
      notes.push({ slug: `note-${letters()}7`, text: note, tag });
      slugs.add(notes[notes.length - 1].slug);
      return send(201, notes[notes.length - 1]);
    }
    if (pathname.startsWith('/api/notes/')) {
      const [slug, comments] = pathname.split('/').slice(3), i = notes.findIndex(n => n.slug === slug);
      if (i < 0) { if (req.method === 'DELETE' && slug !== 'undefined' && !slugs.has(slug)) strays++; return send(404, { error: 'no such note' }); }
      if (comments) return send(200, { comments: [] });
      if (req.method === 'PUT') return send(401, { error: 'sign in first' });
      if (req.method === 'DELETE') { notes.splice(i, 1); return send(204); }
      return send(200, notes[i]);
    }
    if (pathname === '/api/invoices' && req.method === 'GET') return send(200, [...invoices].reverse().map(number => ({ number, customer: customers.get(number) || 'Somebody else' })));
    if (pathname === '/api/invoices' && req.method === 'POST') {
      let number = 1; while (invoices.has(number)) number++;
      const { customer } = JSON.parse(text);
      invoices.add(number); customers.set(number, customer);
      return send(201, { number, customer });
    }
    if (pathname === '/api/invoices' && req.method === 'DELETE') return send(invoices.delete(Number(new URL(req.url, 'http://localhost').searchParams.get('number'))) ? 204 : 404);
    if (pathname === '/api/seats' && req.method === 'GET') return send(200, [...seats].filter(([, customer]) => customer === new URL(req.url, 'http://localhost').searchParams.get('customer')).map(([position, customer]) => ({ position, customer })));
    if (pathname === '/api/seats' && req.method === 'POST') {
      let position = 1; while (seats.has(position)) position++;
      seats.set(position, JSON.parse(text).customer);
      return send(201, { position, customer: seats.get(position) });
    }
    if (pathname === '/api/seats' && req.method === 'DELETE') return send(seats.delete(Number(new URL(req.url, 'http://localhost').searchParams.get('position'))) ? 204 : 404);
    if (pathname === '/api/search') return send(200, { found: tasks.filter(t => t.title.includes(JSON.parse(text).text)) });
    if (pathname === '/api/sessions') { sessions.push(1); return send(201, { booked: true }); }
    for (const [at, html] of [['/seats', SEATS], ['/search', SEARCH], ['/training', TRAINING]]) if (pathname === at) { res.setHeader('content-type', 'text/html'); return res.end(html); }
    if (pathname === '/invoices') { res.setHeader('content-type', 'text/html'); return res.end(INVOICES); }
    if (pathname === '/') { res.setHeader('content-type', 'text/html'); return res.end('<h1>Tasks</h1><ul></ul><script>fetch("/api/tasks").then(r=>r.json()).then(d=>{document.querySelector("ul").innerHTML=d.tasks.map(t=>"<li>"+t.title+"</li>").join("")})</script>'); }
    send(404, { error: 'not found' });
  });
}).listen(4129);
