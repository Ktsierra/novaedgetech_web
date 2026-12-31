import { type HtmlTagDescriptor, type Plugin, defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';

/**
 * The 3D scenes' code and models are asked for once the page is open. This has the browser fetch them ahead of that,
 * behind everything the page itself needs, so they are there by then.
 */
const fetchAhead = (): Plugin => ({
  name: 'fetch-ahead',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (_html, { bundle }) => Object.values(bundle ?? {}).flatMap((file): HtmlTagDescriptor[] => {
      const href = '/' + file.fileName;
      if (file.type === 'chunk') {
        return file.isEntry || href.includes('loadreport') ? [] : [{ tag: 'link', attrs: { rel: 'modulepreload', crossorigin: true, fetchpriority: 'low', href }, injectTo: 'head' }];
      }
      return /\/(sun-shell|asteroids|probe|giant)-[^/]*$/.test(href) ? [{ tag: 'link', attrs: { rel: 'prefetch', href, as: 'fetch', crossorigin: true }, injectTo: 'head' }] : [];
    }),
  },
});

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), fetchAhead()],
});
