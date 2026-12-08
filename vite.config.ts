import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";
import type { Plugin } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getGalleryVideos, MuxError } from "./api/_mux";
import {
  createAltchaChallenge,
  processContact,
  processMarketplaceEnquiry,
  type FormResult,
} from "./api/_forms";

// ── Gallery API dev plugin ────────────────────────────────────────────────────
// Serves /api/gallery-photos and /api/gallery-videos during `npm run dev`.
// Uses loadEnv so credentials from .env.local are available in this Node context
// (process.env does NOT automatically contain .env.local values in Vite).

async function servePhotos(res: ServerResponse, env: Record<string, string>) {
  const apiKey = env.CLOUDINARY_API_KEY;
  const apiSecret = env.CLOUDINARY_API_SECRET;

  if (!apiKey || !apiSecret) {
    console.error("[gallery-api] CLOUDINARY_API_KEY or CLOUDINARY_API_SECRET missing from .env.local");
    res.writeHead(500, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Cloudinary credentials not configured" }));
    return;
  }

  const credentials = Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
  // Build URL manually — URLSearchParams encodes '/' as '%2F' which Cloudinary rejects
  const apiUrl =
    "https://api.cloudinary.com/v1_1/dkhawygrr/resources/by_asset_folder" +
    "?asset_folder=joinmomentum/website/images&resource_type=image&max_results=50&context=true";

  console.log("[gallery-api] Fetching Cloudinary photos…");
  try {
    const r = await fetch(apiUrl, { headers: { Authorization: `Basic ${credentials}` } });
    if (!r.ok) {
      const text = await r.text();
      console.error("[gallery-api] Cloudinary error:", r.status, text);
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: `Cloudinary API error ${r.status}` }));
      return;
    }
    const data = await r.json() as { resources?: Record<string, unknown>[] };
    console.log(`[gallery-api] Cloudinary returned ${data.resources?.length ?? 0} resources`);

    const photos = (data.resources ?? []).map((asset) => {
      const ctx = (asset.context as { custom?: Record<string, string> } | undefined)?.custom ?? {};
      return {
        id: (asset.asset_id ?? asset.public_id) as string,
        caption: ctx.caption ?? "",
        imageUrl: (asset.secure_url as string) ?? "",
        capability: ctx.capability ?? "",
        engagementType: ctx.engagement_type ?? "",
        segment: ctx.segment ?? "",
        region: ctx.region ?? "",
        window: ctx.window ?? "",
      };
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ photos }));
  } catch (err) {
    console.error("[gallery-api] Cloudinary fetch failed:", err);
    res.writeHead(502, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Failed to reach Cloudinary" }));
  }
}

async function serveVideos(res: ServerResponse, env: Record<string, string>) {
  console.log("[gallery-api] Fetching Mux videos…");
  try {
    const videos = await getGalleryVideos(env);
    console.log(`[gallery-api] Mux returned ${videos.length} playable videos`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ videos }));
  } catch (err) {
    const status = err instanceof MuxError ? err.status : 500;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: err instanceof Error ? err.message : "Unexpected error" }));
  }
}

// ── Form POST helpers ─────────────────────────────────────────────────────────

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString())); }
      catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

function sendResult(res: ServerResponse, result: FormResult, headers: Record<string, string> = {}) {
  res.writeHead(result.status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(result.body));
}

// ─────────────────────────────────────────────────────────────────────────────

function galleryApiPlugin(env: Record<string, string>): Plugin {
  return {
    name: "gallery-api-dev",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url === "/api/gallery-photos") {
          servePhotos(res, env).catch(next);
        } else if (req.url === "/api/gallery-videos") {
          serveVideos(res, env).catch(next);
        } else if (req.url === "/api/altcha-challenge" && req.method === "GET") {
          createAltchaChallenge(env)
            .then((r) => sendResult(res, r, { "Cache-Control": "no-store" }))
            .catch(next);
        } else if (req.url === "/api/contact" && req.method === "POST") {
          readBody(req)
            .then((body) => processContact(body, env))
            .then((r) => sendResult(res, r))
            .catch(next);
        } else if (req.url === "/api/marketplace-enquiry" && req.method === "POST") {
          readBody(req)
            .then((body) => processMarketplaceEnquiry(body, env))
            .then((r) => sendResult(res, r))
            .catch(next);
        } else {
          next();
        }
      });
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────

export default defineConfig(({ mode }) => {
  // Load ALL vars from .env.local (empty-string prefix = no VITE_ filter)
  const env = loadEnv(mode, process.cwd(), "");

  return {
    server: {
      host: "::",
      port: 8080,
      hmr: {
        overlay: false,
      },
    },
    plugins: [
      react(),
      mode === "development" && componentTagger(),
      galleryApiPlugin(env),
    ].filter(Boolean),
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "./src"),
      },
    },
  };
});
