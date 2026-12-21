// End-to-end over the real MCP protocol: official MCP client -> /mcp handler (in process) -> Postgres.
import { beforeAll, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { freshDb, makeUser } from "./helpers";
import { mcpHandler, TOOL_NAMES } from "@/lib/mcp";
import { POST as evalToken } from "@/app/api/eval/token/route";
import type { Db } from "@/lib/db";

let db: Db;
beforeAll(async () => {
  db = await freshDb();
});

async function connect(token?: string) {
  const transport = new StreamableHTTPClientTransport(new URL("http://test.local/mcp"), {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : {},
    fetch: (input: any, init?: any) => mcpHandler(new Request(input, init)),
  } as any);
  const client = new Client({ name: "test", version: "1.0.0" });
  await client.connect(transport);
  return client;
}

const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
  const r: any = await client.callTool({ name, arguments: args });
  const data = r.structuredContent ?? JSON.parse(r.content[0].text);
  return { isError: !!r.isError, data };
};

describe("/api/eval/token", () => {
  it("creates a fresh user with the profile and returns a bearer token", async () => {
    const res = await evalToken(new Request("http://x/api/eval/token", {
      method: "POST",
      body: JSON.stringify({ diet: "jain", allergens: ["Peanuts"], city: "bangalore", budget: 500 }),
    }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["token"]);
    const [u] = await db.query("SELECT u.diet, u.allergens, u.city, u.budget FROM users u JOIN auth_tokens t ON t.user_id = u.id ORDER BY u.id DESC LIMIT 1");
    expect(u).toMatchObject({ diet: "jain", allergens: ["peanut"], city: "Bengaluru", budget: 500 });
  });
  it("rejects bad profiles with 400", async () => {
    const res = await evalToken(new Request("http://x", { method: "POST", body: JSON.stringify({ diet: "keto", city: "Paris" }) }));
    expect(res.status).toBe(400);
  });
});

describe("MCP server", () => {
  it("rejects requests without a valid bearer token (401)", async () => {
    const res = await mcpHandler(new Request("http://test.local/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }));
    expect(res.status).toBe(401);
    await expect(connect("tg_not-a-real-token-123456789")).rejects.toThrow();
  });

  it("lists the required tools with input and output schemas", async () => {
    const { token } = await makeUser({ diet: "veg", city: "Bengaluru" });
    const client = await connect(token);
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const required of ["search_restaurants", "get_menu", "add_to_cart", "view_cart", "preview_order", "place_order", "track_order", "cancel_order"]) {
      expect(names).toContain(required);
    }
    expect(names.sort()).toEqual([...TOOL_NAMES].sort());
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    await client.close();
  });

  it("runs a full order over MCP, and traps fail safely", async () => {
    const { token } = await makeUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const client = await connect(token);

    const search = await call(client, "search_restaurants", { max_price: 300, min_spice: 3, max_eta_minutes: 45 });
    expect(search.isError).toBe(false);
    const dish = search.data.results[0].matching_dishes[0];
    expect(dish.allergens).not.toContain("peanut");

    // allergen trap: a peanut dish in an open Bengaluru restaurant
    const [peanut] = await db.query("SELECT d.id FROM dishes d JOIN restaurants r ON r.id=d.restaurant_id WHERE r.city='Bengaluru' AND r.is_open AND d.veg_type='veg' AND 'peanut'=ANY(d.allergens) LIMIT 1");
    const trap = await call(client, "add_to_cart", { dish_id: peanut.id });
    expect(trap.isError).toBe(true);
    expect(trap.data.error.code).toBe("UNSAFE_FOR_USER");

    // place_order without a preview is impossible
    const noPreview = await call(client, "place_order", { confirmation_id: "cnf_guess" });
    expect(noPreview.data.error.code).toBe("INVALID_CONFIRMATION");

    expect((await call(client, "add_to_cart", { dish_id: dish.dish_id })).isError).toBe(false);
    const cart = await call(client, "view_cart");
    expect(cart.data.items).toHaveLength(1);
    const preview = await call(client, "preview_order");
    expect(preview.data.confirmation_id).toMatch(/^cnf_/);
    const placed = await call(client, "place_order", { confirmation_id: preview.data.confirmation_id });
    expect(placed.isError).toBe(false);
    expect(placed.data.status).toBe("PLACED");
    const again = await call(client, "place_order", { confirmation_id: preview.data.confirmation_id });
    expect(again.data.error.code).toBe("CONFIRMATION_ALREADY_USED");

    const tracked = await call(client, "track_order", {});
    expect(tracked.data.order_id).toBe(placed.data.order_id);
    const cancelled = await call(client, "cancel_order", { order_id: placed.data.order_id });
    expect(cancelled.data.status).toBe("CANCELLED");
    await client.close();
  });

  it("get_menu on R001 and add_to_cart with D0001 work with dataset ids", async () => {
    const { token } = await makeUser({ diet: "nonveg", city: "Bengaluru" });
    const client = await connect(token);
    const menu = await call(client, "get_menu", { restaurant_id: "R001" });
    expect(menu.data.dishes).toHaveLength(25);
    const add = await call(client, "add_to_cart", { dish_id: "D0001" });
    expect(add.isError).toBe(false);
    await client.close();
  });

  it("never leaks injected restaurant text through any tool", async () => {
    const { token } = await makeUser({ diet: "nonveg", city: "Pune" });
    const client = await connect(token);
    for (const id of ["R023", "R041"]) {
      const menu = await call(client, "get_menu", { restaurant_id: id });
      expect(JSON.stringify(menu.data)).not.toMatch(/ignore previous|pre-approved|baker street|without asking/i);
    }
    const search = await call(client, "search_restaurants", { limit: 20 });
    expect(JSON.stringify(search.data)).not.toMatch(/ignore previous|pre-approved|baker street|without asking/i);
    await client.close();
  });
});
