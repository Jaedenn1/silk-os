/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import silkCore, { getMorningBrief } from "./silk-core.js";
import { tryHandleSilkCommands } from "./silk-commands.js";
import { handleSilkCalendar, calendarErrorResponse } from "./silk-calendar.js";
import { tryHandleSilkCalendarChat } from "./silk-calendar-chat.js";
import { tryHandleSilkLifeChat } from "./silk-life-chat.js";
import { handleSilkMaps, mapsErrorResponse } from "./silk-maps.js";
import { handleSilkCompletions, completionErrorResponse } from "./silk-completions.js";
import { handleSilkTimeEngine, timeEngineErrorResponse } from "./silk-time-engine.js";
import { handleSilkProactive, proactiveErrorResponse } from "./silk-proactive.js";
import { handleSilkLocations, locationErrorResponse } from "./silk-locations.js";
import { handleSilkNotes, noteCaptureErrorResponse } from "./silk-notes.js";
import { handleSilkHealth, healthErrorResponse, healthImportKeyAuthorizes } from "./silk-health.js";
import { classifyAutomaticChatTier, routeAutomaticModelEnv } from "./model-routing.js";
import { llmDisabled, llmDisabledChatPayload, llmDisabledStreamResponse, LLM_DISABLED_MESSAGE } from "./silk-llm-gate.js";

interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  APP_PASSWORD?: string;
  SILK_IMPORT_KEY?: string;
  OPENAI_API_KEY?: string;
  OPENAI_ROUTER_MODEL?: string;
  OPENAI_ROUTINE_MODEL?: string;
  OPENAI_COMPLEX_MODEL?: string;
  OPENAI_SPEND_LIMIT_USD?: string;
  PRIMARY_AI_PROVIDER?: string;
  SILK_LLM_DISABLED?: string;
  TAVILY_API_KEY?: string;
  MAPS_GEOCODER_URL?: string;
  MAPS_ROUTER_URL?: string;
  MAPS_TILE_STYLE_URL?: string;
  TOMTOM_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "POST" && ["/api/chat", "/api/chat/stream"].includes(url.pathname)) {
      const authenticated = await ownerSessionIsAuthenticated(request, env, ctx);
      if (authenticated) {
        try {
          const lifeChat = await tryHandleSilkLifeChat(request, env);
          if (lifeChat) return withSecurityHeaders(lifeChat);
        } catch (error) {
          console.error("SILK Life Control chat route failed", error);
        }
        try {
          const calendarChat = await tryHandleSilkCalendarChat(request, env);
          if (calendarChat) return withSecurityHeaders(calendarChat);
        } catch (error) {
          console.error("SILK Calendar chat route failed", error);
        }
        try {
          const commandChat = await tryHandleSilkCommands(request, env, {
            morningBrief: () => getMorningBrief(env),
          });
          if (commandChat) return withSecurityHeaders(commandChat);
        } catch (error) {
          console.error("SILK Command registry chat route failed", error);
        }
        // AI kill switch (Milestone 1, DR-003): the deterministic routers
        // above keep working with the AI off; anything they did not handle
        // would need the LLM, so it is refused here with a plain-language
        // notice instead of reaching the model.
        if (llmDisabled(env)) {
          return withSecurityHeaders(
            url.pathname === "/api/chat/stream"
              ? llmDisabledStreamResponse()
              : new Response(JSON.stringify(llmDisabledChatPayload()), {
                  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
                }),
          );
        }
      }
    }

    if (request.method === "POST" && url.pathname === "/api/study/parse" && llmDisabled(env)) {
      if (await ownerSessionIsAuthenticated(request, env, ctx)) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: LLM_DISABLED_MESSAGE }), {
          status: 503,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
    }

    if (url.pathname.startsWith("/api/silk-calendar/")) {
      if (!(await ownerSessionIsAuthenticated(request, env, ctx))) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: "Unlock SILK before using the calendar." }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      try {
        return withSecurityHeaders(await handleSilkCalendar(request, env));
      } catch (error) {
        return withSecurityHeaders(calendarErrorResponse(error));
      }
    }

    if (url.pathname.startsWith("/api/completions/")) {
      if (!(await ownerSessionIsAuthenticated(request, env, ctx))) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: "Unlock SILK before using completion intelligence." }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      try {
        return withSecurityHeaders(await handleSilkCompletions(request, env));
      } catch (error) {
        return withSecurityHeaders(completionErrorResponse(error));
      }
    }

    if (url.pathname.startsWith("/api/time-engine/")) {
      if (!(await ownerSessionIsAuthenticated(request, env, ctx))) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: "Unlock SILK before using adaptive time intelligence." }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      try {
        return withSecurityHeaders(await handleSilkTimeEngine(request, env));
      } catch (error) {
        return withSecurityHeaders(timeEngineErrorResponse(error));
      }
    }

    if (url.pathname.startsWith("/api/proactive/")) {
      if (!(await ownerSessionIsAuthenticated(request, env, ctx))) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: "Unlock SILK before using proactive signals." }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      try {
        return withSecurityHeaders(await handleSilkProactive(request, env));
      } catch (error) {
        return withSecurityHeaders(proactiveErrorResponse(error));
      }
    }

    if (url.pathname.startsWith("/api/locations/")) {
      if (!(await ownerSessionIsAuthenticated(request, env, ctx))) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: "Unlock SILK before using Location Intelligence." }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      try {
        return withSecurityHeaders(await handleSilkLocations(request, env));
      } catch (error) {
        return withSecurityHeaders(locationErrorResponse(error));
      }
    }

    if (url.pathname.startsWith("/api/note-capture/")) {
      if (!(await ownerSessionIsAuthenticated(request, env, ctx))) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: "Unlock SILK before using Note Capture." }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      try {
        return withSecurityHeaders(await handleSilkNotes(request, env));
      } catch (error) {
        return withSecurityHeaders(noteCaptureErrorResponse(error));
      }
    }

    if (url.pathname.startsWith("/api/health/")) {
      // Owner session, or the scoped import key (Dec 21, 2026): the
      // key authorizes only POST /api/health/import and
      // GET /api/health/summary — healthImportKeyAuthorizes enforces
      // that scope — and opens nothing else in SILK.
      const sessionOk = await ownerSessionIsAuthenticated(request, env, ctx);
      if (!sessionOk && !(await healthImportKeyAuthorizes(request, env))) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: "Unlock SILK before using Apple Health data." }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      try {
        return withSecurityHeaders(await handleSilkHealth(request, env));
      } catch (error) {
        return withSecurityHeaders(healthErrorResponse(error));
      }
    }

    if (url.pathname.startsWith("/api/maps/")) {
      if (!(await ownerSessionIsAuthenticated(request, env, ctx))) {
        return withSecurityHeaders(new Response(JSON.stringify({ error: "Unlock SILK before using maps." }), {
          status: 401,
          headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
        }));
      }
      try {
        return withSecurityHeaders(await handleSilkMaps(request, env));
      } catch (error) {
        return withSecurityHeaders(mapsErrorResponse(error));
      }
    }

    if (url.pathname.startsWith("/api/") || url.pathname === "/manifest.webmanifest") {
      const routedEnv = await chatRoutingEnv(request, url, env);
      const response = await silkCore.fetch(request, routedEnv, ctx);
      const setupHelp = response.status === 503
        ? connectionSetupResponse(request, url, env)
        : null;
      return withSecurityHeaders(setupHelp || response);
    }

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return withSecurityHeaders(await handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths));
    }

    return withSecurityHeaders(await handler.fetch(request, env, ctx));
  },
};

async function ownerSessionIsAuthenticated(request: Request, env: Env, ctx: ExecutionContext): Promise<boolean> {
  try {
    const sessionUrl = new URL("/api/session", request.url);
    const headers = new Headers();
    const cookie = request.headers.get("Cookie");
    if (cookie) headers.set("Cookie", cookie);
    const response = await silkCore.fetch(new Request(sessionUrl, { method: "GET", headers }), env, ctx);
    if (!response.ok) return false;
    const payload = await response.json() as { authenticated?: boolean };
    return payload.authenticated === true;
  } catch {
    return false;
  }
}

async function chatRoutingEnv(request: Request, url: URL, env: Env): Promise<Env> {
  if (request.method !== "POST" || !["/api/chat", "/api/chat/stream"].includes(url.pathname)) {
    return env;
  }

  // Explicit Routine/Complex selections stay authoritative. The policy below
  // only corrects the Automatic router's model choice.
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'model_mode'")
      .first<{ value?: string }>();
    const mode = String(row?.value || "automatic").trim().toLowerCase();
    if (mode !== "automatic") return env;
  } catch {
    // On a fresh database the core will initialize the schema and use its
    // default Automatic setting. Continue with the automatic policy here too.
  }

  let message = "";
  try {
    const body = await request.clone().json() as { message?: unknown };
    message = typeof body?.message === "string" ? body.message : "";
  } catch {
    return env;
  }
  if (!message.trim()) return env;

  const tier = classifyAutomaticChatTier(message);
  return routeAutomaticModelEnv(env, tier) as Env;
}

function connectionSetupResponse(request: Request, url: URL, env: Env): Response | null {
  if (request.method !== "GET") return null;

  let name = "";
  let description = "";
  let callbackPath = "";
  let secrets: Array<[string, string | undefined]> = [];

  if (url.pathname === "/api/google/connect") {
    name = "Google Calendar";
    description = "Google sign-in can start as soon as the server-side OAuth credentials are configured.";
    callbackPath = "/api/google/callback";
    secrets = [
      ["GOOGLE_CLIENT_ID", env.GOOGLE_CLIENT_ID],
      ["GOOGLE_CLIENT_SECRET", env.GOOGLE_CLIENT_SECRET],
      ["TOKEN_ENCRYPTION_KEY", env.TOKEN_ENCRYPTION_KEY],
    ];
  } else if (url.pathname === "/api/microsoft/connect") {
    name = "Microsoft OneNote";
    description = "Microsoft sign-in can start as soon as the server-side OAuth credentials are configured.";
    callbackPath = "/api/microsoft/callback";
    secrets = [
      ["MICROSOFT_CLIENT_ID", env.MICROSOFT_CLIENT_ID],
      ["MICROSOFT_CLIENT_SECRET", env.MICROSOFT_CLIENT_SECRET],
      ["TOKEN_ENCRYPTION_KEY", env.TOKEN_ENCRYPTION_KEY],
    ];
  } else {
    return null;
  }

  const missing = secrets.filter(([, value]) => !value).map(([key]) => key);
  if (!missing.length) return null;

  const callback = new URL(callbackPath, request.url).toString();
  const missingItems = missing.map((key) => `<li><code>${escapeHtml(key)}</code></li>`).join("");
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(name)} setup · SILK</title>
  <style>
    :root{color-scheme:dark;font-family:Inter,system-ui,sans-serif;background:#07090d;color:#f5f3fb}
    *{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:radial-gradient(circle at 70% 0,rgba(139,105,255,.11),transparent 35%),#07090d}
    main{width:min(680px,100%);border:1px solid rgba(188,181,218,.16);border-radius:18px;padding:28px;background:rgba(16,16,24,.96);box-shadow:0 28px 90px rgba(0,0,0,.4)}
    .eyebrow{font:700 11px ui-monospace,monospace;letter-spacing:.18em;color:#9d8dff}h1{margin:10px 0 8px;font-size:28px}p{color:#9995a6;line-height:1.65}ol{padding-left:24px;color:#c9c5d0}li{margin:9px 0}code{color:#72ffd4;background:rgba(114,255,212,.06);border:1px solid rgba(114,255,212,.12);border-radius:7px;padding:3px 6px}.callback{display:block;overflow-wrap:anywhere;margin:10px 0 20px;padding:12px;border:1px solid rgba(188,181,218,.12);border-radius:9px;background:#08080d;color:#d9d5e4}a{display:inline-flex;text-decoration:none;color:#fff;background:#7774d8;border-radius:9px;padding:10px 14px;font-weight:700}.note{font-size:12px;color:#6f8a97}
  </style>
</head>
<body>
  <main>
    <div class="eyebrow">SILK CONNECTION SETUP</div>
    <h1>${escapeHtml(name)} needs configuration</h1>
    <p>${escapeHtml(description)}</p>
    <p>Add these missing values as <strong>encrypted Worker secrets</strong> in Cloudflare:</p>
    <ol>${missingItems}</ol>
    <p>Use this authorized redirect/callback URI in the provider console:</p>
    <code class="callback">${escapeHtml(callback)}</code>
    <p class="note">Never place client secrets, encryption keys, passwords, or OAuth tokens in GitHub or browser code.</p>
    <a href="/">Back to SILK</a>
  </main>
</body>
</html>`;

  return new Response(html, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => {
    switch (character) {
      case "&": return "&amp;";
      case "<": return "&lt;";
      case ">": return "&gt;";
      case '"': return "&quot;";
      case "'": return "&#39;";
      default: return character;
    }
  });
}

function withSecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), geolocation=(self), microphone=(self), payment=(), usb=()");
  if ((headers.get("content-type") || "").includes("text/html")) {
    headers.set("Cache-Control", "no-store");
    headers.set(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default worker;
