// A small task API, for tests that call it with Playwright's `request` and open no browser.
const http = require('http');
let next = 3;
const tasks = [{ id: 1, title: 'Buy milk', done: false, points: 3 }, { id: 2, title: 'Pay rent', done: true, points: 5 }];
let strays = 0; // deletes by a wrong id: what a test's cleanup would do if a fault changed the id of the task it made

http.createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(body === undefined ? undefined : JSON.stringify(body)); };
  let text = '';
  req.on('data', d => { text += d; }).on('end', () => {
    const { pathname } = new URL(req.url, 'http://localhost'), id = Number((/^\/api\/tasks\/(-?\w+)$/.exec(pathname) || [])[1]);
    const at = tasks.findIndex(t => t.id === id);
    if (pathname === '/api/stats') return send(200, { titles: tasks.map(t => t.title), strays });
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
    if (pathname === '/') { res.setHeader('content-type', 'text/html'); return res.end('<h1>Tasks</h1><ul></ul><script>fetch("/api/tasks").then(r=>r.json()).then(d=>{document.querySelector("ul").innerHTML=d.tasks.map(t=>"<li>"+t.title+"</li>").join("")})</script>'); }
    send(404, { error: 'not found' });
  });
}).listen(4129);
