// Vite plugin, `npm run dev` only (apply: 'serve'), so none of it can reach a
// build. See shim.js for what it does in the browser and README.md for use.
import { readSchema } from './schema.mjs';
import { makeApi } from './api.mjs';

export function worstCaseData() {
  let root, schema;
  const apis = {};
  // "worst" or "worst-staff": the data, then who is signed in.
  const apiFor = (key) => (apis[key] ??= makeApi(schema ??= readSchema(root), ...key.split('-')));
  return {
    name: 'worst-case-data',
    apply: 'serve',
    configResolved(c) { root = c.root; },
    transformIndexHtml: { order: 'pre', handler: () => [{ tag: 'script', attrs: { type: 'module', src: '/dev/worst-case/shim.js' }, injectTo: 'body-prepend' }] },
    configureServer(server) {
      server.middlewares.use('/__data', async (req, res) => {
        const [, state, rest] = /^\/([\w-]+)(\/.*)$/.exec(req.url) ?? [];
        const chunks = []; for await (const c of req) chunks.push(c);
        let body; try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { /* a file, or nothing */ }
        const api = apiFor(state);
        let out;
        try { out = rest === '/session' ? { status: 200, body: api.session } : api.handle(req.method, new URL(rest, 'http://x'), req.headers, body); }
        catch (e) { server.config.logger.error(`worst-case-data ${rest}: ${e.stack}`); out = { status: 500, body: { message: e.message } }; }
        res.statusCode = out.status;
        res.setHeader('content-type', 'application/json');
        if (out.range) res.setHeader('content-range', out.range);
        res.end(out.body === undefined || req.method === 'HEAD' ? undefined : JSON.stringify(out.body));
      });
    },
  };
}
