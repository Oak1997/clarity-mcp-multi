#!/usr/bin/env node
/**
 * clarity-mcp-multi — proxy MCP multi-cliente per Microsoft Clarity.
 *
 * - Registro `cliente -> token` da env CLARITY_TOKENS (JSON) e/o CLARITY_TOKENS_FILE.
 * - Tool di gestione: clarity_clienti, clarity_usa_cliente (passi SOLO il nome → il token
 *   non transita mai dalla chat).
 * - Tutti gli altri tool sono quelli del server UFFICIALE @microsoft/clarity-mcp-server,
 *   eseguito come @latest e inoltrato 1:1 → parità di funzioni + update automatici.
 */
import { readFileSync } from "node:fs";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

const OFFICIAL_ARGS = ["-y", "@microsoft/clarity-mcp-server@latest"];

// ---- Registro clienti -> token -------------------------------------------
function loadTokens(): Record<string, string> {
  const out: Record<string, string> = {};
  const merge = (raw: string, src: string) => {
    try {
      const j = JSON.parse(raw);
      for (const [k, v] of Object.entries(j)) out[k.toLowerCase().trim()] = String(v);
    } catch (e) {
      console.error(`[clarity-multi] ${src} non è JSON valido: ${(e as Error).message}`);
    }
  };
  if (process.env.CLARITY_TOKENS_FILE) {
    try {
      merge(readFileSync(process.env.CLARITY_TOKENS_FILE, "utf8"), "CLARITY_TOKENS_FILE");
    } catch (e) {
      console.error(`[clarity-multi] impossibile leggere CLARITY_TOKENS_FILE: ${(e as Error).message}`);
    }
  }
  if (process.env.CLARITY_TOKENS) merge(process.env.CLARITY_TOKENS, "CLARITY_TOKENS");
  return out;
}

const TOKENS = loadTokens();
let activeClient: string | null =
  (process.env.CLARITY_DEFAULT_CLIENT || "").toLowerCase().trim() || Object.keys(TOKENS)[0] || null;

// ---- Child: il server ufficiale, riavviato col token del cliente attivo ----
let child: Client | null = null;
let childForToken: string | null = null;
let childTools: Tool[] = [];

async function ensureChild(): Promise<void> {
  if (!activeClient) throw new Error("Nessun cliente Clarity attivo. Usa clarity_usa_cliente(cliente).");
  const token = TOKENS[activeClient];
  if (!token) throw new Error(`Cliente "${activeClient}" non presente nel registro CLARITY_TOKENS.`);
  if (child && childForToken === token) return;
  if (child) {
    try { await child.close(); } catch { /* noop */ }
    child = null;
  }
  const transport = new StdioClientTransport({
    command: "npx",
    args: [...OFFICIAL_ARGS, `--clarity_api_token=${token}`],
  });
  const c = new Client({ name: "clarity-mcp-multi-proxy", version: "0.1.0" }, { capabilities: {} });
  await c.connect(transport);
  childTools = (await c.listTools()).tools ?? [];
  child = c;
  childForToken = token;
}

// ---- Tool di gestione (nostri) -------------------------------------------
const MGMT_TOOLS: Tool[] = [
  {
    name: "clarity_clienti",
    description: "Elenca i clienti Clarity configurati (solo nomi) e qual è quello attivo. Nessun token esposto.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "clarity_usa_cliente",
    description:
      "Imposta il cliente Clarity attivo passando SOLO il nome: il server usa il token corrispondente dal registro " +
      "(il token non passa dalla chat). Chiamalo prima di leggere i dati quando lavori su un cliente specifico.",
    inputSchema: {
      type: "object",
      properties: { cliente: { type: "string", description: "Nome del cliente, come configurato in CLARITY_TOKENS." } },
      required: ["cliente"],
      additionalProperties: false,
    },
  },
];

const server = new Server(
  { name: "clarity-mcp-multi", version: "0.1.0" },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  if (activeClient && TOKENS[activeClient]) {
    try { await ensureChild(); } catch (e) {
      console.error(`[clarity-multi] server ufficiale non avviato: ${(e as Error).message}`);
    }
  }
  return { tools: [...MGMT_TOOLS, ...childTools] };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = (request.params.arguments ?? {}) as Record<string, unknown>;

  if (name === "clarity_clienti") {
    return { content: [{ type: "text", text: JSON.stringify({ clienti: Object.keys(TOKENS), attivo: activeClient }, null, 2) }] };
  }

  if (name === "clarity_usa_cliente") {
    const cliente = String(args.cliente ?? "").toLowerCase().trim();
    if (!cliente) return { content: [{ type: "text", text: "Specifica il nome del cliente." }], isError: true };
    if (!TOKENS[cliente]) {
      return { content: [{ type: "text", text: `Cliente "${cliente}" non configurato. Disponibili: ${Object.keys(TOKENS).join(", ") || "(nessuno)"}.` }], isError: true };
    }
    activeClient = cliente;
    try {
      await ensureChild();
      return { content: [{ type: "text", text: `Cliente Clarity attivo: ${cliente}. Tool disponibili: ${childTools.map((t) => t.name).join(", ")}.` }] };
    } catch (e) {
      return { content: [{ type: "text", text: `Cliente impostato ma avvio del server ufficiale fallito: ${(e as Error).message}` }], isError: true };
    }
  }

  // inoltro 1:1 al server ufficiale
  try { await ensureChild(); } catch (e) {
    return { content: [{ type: "text", text: (e as Error).message }], isError: true };
  }
  return (await child!.callTool({ name, arguments: args })) as any;
});

async function main() {
  await server.connect(new StdioServerTransport());
  console.error(
    `[clarity-mcp-multi] avviato. Clienti: ${Object.keys(TOKENS).join(", ") || "(nessuno — configura CLARITY_TOKENS)"}. Attivo: ${activeClient ?? "nessuno"}.`,
  );
}

main().catch((e) => { console.error(e); process.exit(1); });
