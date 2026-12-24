// TCP proxy between the app and Postgres, for failure tests:
//   POST /control {"delayMs": 40}   add latency to every chunk in both directions
//   POST /control {"cut": true}     drop every open connection (a network blip / DB failover)
//   POST /control {"down": true}    refuse new connections until {"down": false}
//
//   npx tsx stress/db-proxy.mts --listen 5545 --target 5544 --control 5546
import http from "node:http";
import net from "node:net";

const arg = (k: string, d: number) => Number(process.argv[process.argv.indexOf(k) + 1] || d);
const listen = arg("--listen", 5545);
const target = arg("--target", 5544);
const control = arg("--control", 5546);
let delayMs = 0;
let down = false;
const open = new Set<net.Socket>();
let total = 0;

function pipeDelayed(from: net.Socket, to: net.Socket) {
  from.on("data", (chunk) => {
    if (!delayMs) return void to.write(chunk);
    from.pause();
    setTimeout(() => {
      to.write(chunk);
      from.resume();
    }, delayMs);
  });
  from.on("end", () => to.end());
  from.on("error", () => to.destroy());
  from.on("close", () => to.destroy());
}

net
  .createServer((client) => {
    if (down) return void client.destroy();
    total++;
    const upstream = net.connect(target, "127.0.0.1");
    open.add(client);
    open.add(upstream);
    client.on("close", () => open.delete(client));
    upstream.on("close", () => open.delete(upstream));
    pipeDelayed(client, upstream);
    pipeDelayed(upstream, client);
  })
  .listen(listen, "127.0.0.1");

http
  .createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      if (req.method === "POST") {
        const c = JSON.parse(b || "{}");
        if (typeof c.delayMs === "number") delayMs = c.delayMs;
        if (typeof c.down === "boolean") down = c.down;
        if (c.cut) for (const s of open) s.destroy();
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ delayMs, down, open: open.size / 2, total }));
    });
  })
  .listen(control, "127.0.0.1", () => console.log(`db proxy :${listen} -> :${target}, control :${control}`));
