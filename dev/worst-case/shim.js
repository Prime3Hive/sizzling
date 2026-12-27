// Runs before the app, in `npm run dev` only, and does nothing until a page is
// opened with ?data=demo|worst|empty|one|many. From then on, in this tab,
// every request to Supabase is answered by the dev server with made-up data:
// nothing is read from or written to the real database, and the real sign-in
// kept in this browser is left untouched. ?data=live turns it off.
const KEY = 'dev-data-state';
const STATES = [['demo', 'Demo'], ['worst', 'Worst case'], ['empty', 'Empty'], ['one', 'One'], ['many', '1,000 rows']];
const asked = new URLSearchParams(location.search).get('data');
if (asked) { if (STATES.some(([k]) => k === asked)) sessionStorage.setItem(KEY, asked); else sessionStorage.removeItem(KEY); }
const state = sessionStorage.getItem(KEY);
// ?as=staff signs in as an ordinary member of staff; ?as=admin (the default) sees everything.
const who = new URLSearchParams(location.search).get('as');
if (who) sessionStorage.setItem(`${KEY}-as`, who === 'staff' ? 'staff' : 'admin');
const api = `/__data/${state}-${sessionStorage.getItem(`${KEY}-as`) ?? 'admin'}`;

if (state) {
  const isSupabase = (u) => /\.supabase\.co$/.test(new URL(u, location.href).hostname);

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const req = new Request(input, init);
    if (!isSupabase(req.url)) return realFetch(input, init);
    const u = new URL(req.url);
    const body = ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer();
    return realFetch(`${api}${u.pathname}${u.search}`, { method: req.method, headers: { accept: req.headers.get('accept') ?? '*/*', 'content-type': req.headers.get('content-type') ?? 'application/json' }, body });
  };

  // No live updates: a socket that never opens.
  const RealWS = window.WebSocket;
  window.WebSocket = new Proxy(RealWS, {
    construct(T, args) {
      if (!isSupabase(String(args[0]).replace(/^ws/, 'http'))) return new T(...args);
      return Object.assign(new EventTarget(), { readyState: 0, close() {}, send() {}, url: String(args[0]) });
    },
  });

  // The session lives in memory, so the real one in localStorage is never read or replaced.
  const memory = new Map();
  const { getItem, setItem, removeItem } = Storage.prototype;
  const session = new XMLHttpRequest();
  session.open('GET', `${api}/session`, false);
  session.send();
  const isAuth = (k) => /^sb-.*-auth-token/.test(k);
  Storage.prototype.getItem = function (k) { return this === localStorage && isAuth(k) ? memory.get(k) ?? (/-auth-token$/.test(k) && !memory.has(k) ? session.responseText : null) : getItem.call(this, k); };
  Storage.prototype.setItem = function (k, v) { if (this === localStorage && isAuth(k)) memory.set(k, v); else setItem.call(this, k, v); };
  Storage.prototype.removeItem = function (k) { if (this === localStorage && isAuth(k)) memory.set(k, null); else removeItem.call(this, k); };

  const bar = document.createElement('div');
  bar.id = 'dev-data-switch';
  bar.setAttribute('style', 'position:fixed;left:50%;bottom:4px;transform:translateX(-50%);z-index:2147483647;display:flex;gap:2px;padding:3px;border-radius:999px;background:#d4d4d4;font:12px/1 system-ui;white-space:nowrap');
  for (const [k, label] of [...STATES, ['live', 'Off']]) {
    const b = document.createElement('button');
    b.textContent = label;
    b.setAttribute('style', `border:0;border-radius:999px;padding:5px 9px;cursor:pointer;color:#171717;background:${k === state ? '#fff' : 'transparent'}`);
    b.onclick = () => { const u = new URL(location.href); u.searchParams.set('data', k); location.href = u.href; };
    bar.append(b);
  }
  document.body.append(bar);
}
