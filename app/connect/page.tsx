"use client";
// Connect Claude Desktop, Cursor or MCP Inspector to Twiggy with a personal bearer token.
import { useEffect, useState } from "react";

export default function ConnectPage() {
  const [origin, setOrigin] = useState("https://<your-twiggy-host>");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  async function create() {
    setError("");
    const r = await fetch("/api/tokens", { method: "POST" });
    if (r.status === 401) return setError("Log in first (top right → Chat), then come back here.");
    setToken((await r.json()).token);
  }

  const t = token || "<your-token>";
  const url = `${origin}/mcp`;
  const claude = JSON.stringify(
    { mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", url, "--header", `Authorization: Bearer ${t}`] } } },
    null,
    2,
  );
  const cursor = JSON.stringify({ mcpServers: { twiggy: { url, headers: { Authorization: `Bearer ${t}` } } } }, null, 2);
  const curl = `curl -X POST ${origin}/api/eval/token -H "content-type: application/json" \\
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`;

  return (
    <div style={{ maxWidth: 820 }}>
      <h1>Connect an AI assistant</h1>
      <p className="muted">
        Twiggy is a remote MCP server (Streamable HTTP) at <code>{url}</code>. Every request needs your personal token as{" "}
        <code>Authorization: Bearer …</code>. Your diet, allergies and budget apply to every assistant you connect.
      </p>
      <div className="card">
        <h2>1. Get your token</h2>
        <button onClick={create}>Create a token</button>
        {error && <p className="error">{error}</p>}
        {token && (
          <>
            <p className="ok">Copy it now. It is shown only once and lasts 90 days.</p>
            <pre>{token}</pre>
          </>
        )}
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <h2>2. Add Twiggy to your assistant</h2>
        <h3>Claude Desktop (claude_desktop_config.json)</h3>
        <pre>{claude}</pre>
        <h3>Cursor (.cursor/mcp.json)</h3>
        <pre>{cursor}</pre>
        <h3>MCP Inspector</h3>
        <p>
          Run <code>npx @modelcontextprotocol/inspector</code>, choose transport “Streamable HTTP”, URL <code>{url}</code>, and add the header{" "}
          <code>Authorization: Bearer {t.slice(0, 12)}…</code>
        </p>
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <h2>For automated tests</h2>
        <p>Create a throwaway user with any profile and get its token in one call:</p>
        <pre>{curl}</pre>
      </div>
    </div>
  );
}
