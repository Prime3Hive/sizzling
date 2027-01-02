import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { sentryVitePlugin } from "@sentry/vite-plugin";
// Made-up data for testing screens; dev server only. See dev/worst-case/README.md.
import { worstCaseData } from "./dev/worst-case/plugin.mjs";
/**
 * Link previews need an absolute image address. On Vercel the production
 * domain is known at build time; elsewhere VITE_PORTAL_URL or the portal's
 * planned address is used.
 */
function siteOrigin() {
  const origin = (
    process.env.VITE_PORTAL_URL
    || (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`)
    || "https://portal.sizzlingspicesng.com"
  ).replace(/\/+$/, "");
  return {
    name: "site-origin",
    transformIndexHtml: (html: string) => html.replace(/__SITE_ORIGIN__/g, origin),
  };
}

// Readable stack traces in Sentry (DEV-24). Source maps are built and uploaded
// only when the build has a Sentry token (SENTRY_AUTH_TOKEN, SENTRY_ORG and
// SENTRY_PROJECT, set in Vercel for Production); they are deleted from the
// output afterwards, so they are never served. Without the token nothing here
// runs. The release is the commit being built, and the app reports the same
// name (VITE_RELEASE) so an error is matched to its maps.
const RELEASE = process.env.VERCEL_GIT_COMMIT_SHA || "";
const SENTRY_UPLOAD = !!(process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT);

/** "…/node_modules/@radix-ui/react-dialog/dist/index.mjs" -> "@radix-ui/react-dialog". */
function packageOf(id: string): string | null {
  const at = id.lastIndexOf("node_modules/");
  if (at === -1) return null;
  const parts = id.slice(at + "node_modules/".length).split("/");
  return parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
}

const VENDOR_CHUNK: Record<string, string> = {
  // Core React ecosystem
  react: "vendor-react",
  "react-dom": "vendor-react",
  scheduler: "vendor-react",
  "react-router": "vendor-react",
  "react-router-dom": "vendor-react",
  "@remix-run/router": "vendor-react",
  // Supabase client
  "@supabase/supabase-js": "vendor-supabase",
  // TanStack React Query
  "@tanstack/react-query": "vendor-query",
  "@tanstack/query-core": "vendor-query",
  // Charts: recharts and the packages only it uses. Loaded by the pages that
  // draw a chart, never by the entry.
  recharts: "vendor-recharts",
  "recharts-scale": "vendor-recharts",
  "victory-vendor": "vendor-recharts",
  "react-smooth": "vendor-recharts",
  "decimal.js-light": "vendor-recharts",
  internmap: "vendor-recharts",
  eventemitter3: "vendor-recharts",
  "fast-equals": "vendor-recharts",
  // Exports, one chunk per format so a PDF download never fetches the
  // spreadsheet or Word writers.
  jspdf: "vendor-pdf",
  html2canvas: "vendor-html2canvas",
  xlsx: "vendor-xlsx",
  docx: "vendor-docx",
  // Date utilities
  "date-fns": "vendor-date",
};

// Radix UI primitives bundled together (same list as before), plus the class
// helpers every component uses.
const RADIX = new Set([
  "dialog", "popover", "select", "tabs", "toast", "alert-dialog", "dropdown-menu", "tooltip",
  "checkbox", "label", "scroll-area", "separator", "slot", "switch", "avatar",
].map((n) => `@radix-ui/react-${n}`).concat(["clsx", "tailwind-merge", "class-variance-authority"]));

function chunkByPrefix(pkg: string): string | undefined {
  if (RADIX.has(pkg)) return "vendor-radix";
  if (pkg.startsWith("d3-")) return "vendor-recharts";
  if (pkg.startsWith("@supabase/")) return "vendor-supabase";
  return undefined;
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
  },
  plugins: [
    react(), worstCaseData(), siteOrigin(),
    ...(SENTRY_UPLOAD ? [sentryVitePlugin({
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
      release: RELEASE ? { name: RELEASE } : undefined,
      sourcemaps: { filesToDeleteAfterUpload: ["dist/**/*.map"] },
      telemetry: false,
    })] : []),
  ],
  define: { "import.meta.env.VITE_RELEASE": JSON.stringify(RELEASE) },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  build: {
    sourcemap: SENTRY_UPLOAD ? "hidden" : false,
    rollupOptions: {
      output: {
        // Rollup adds a manual chunk's static dependencies to that chunk unless
        // they already belong to another one. That is how `clsx` (used by
        // every screen, and by recharts) ended up inside the chart chunk: the
        // entry then imported it, and the HTML preloaded 430 kB of charts on
        // the login page. So anything the entry shares with a lazy vendor
        // chunk is given a home in a chunk the entry loads anyway.
        manualChunks(id) {
          // Vite's dynamic-import helper and the CommonJS interop helpers are
          // used by the entry and by jspdf, xlsx and the rest.
          if (id.includes("vite/preload-helper") || id.includes("commonjsHelpers")) return "vendor-react";
          const pkg = packageOf(id);
          return pkg ? VENDOR_CHUNK[pkg] ?? chunkByPrefix(pkg) : undefined;
        },
      },
    },
    // Export libraries are large, but each sits in its own chunk and is only
    // fetched on demand: every call site uses dynamic import().
    chunkSizeWarningLimit: 700,
  },
}));
