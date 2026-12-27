import http from "node:http";
import net from "node:net";

// Loopback TCP completes its handshake instantly, so the first client bytes of each
// connection also pay `setupRtts` round trips (TCP, plus public TLS for a tunnel).
const [upstreamPort] = process.argv.slice(2).map(Number);
const net_ = { rttMs: 0, setupRtts: 1, mbps: 0, accept: true };
const totals = { up: 0, down: 0, accepted: 0, refused: 0 };
const links = new Set();

function pipe(from, to, link, direction, extraDelay) {
  const queue = [];
  let timer;
  let freeAt = 0;
  let ended = false;
  const flush = () => {
    timer = undefined;
    if (link.dead) return;
    const now = performance.now();
    while (queue.length && queue[0].at <= now + 0.3) {
      const item = queue.shift();
      if (item.end) to.end();
      else if (!to.destroyed) to.write(item.data);
    }
    schedule();
  };
  const schedule = () => {
    if (timer || !queue.length) return;
    timer = setTimeout(flush, Math.max(0, queue[0].at - performance.now()));
  };
  const push = (item, bytes) => {
    const now = performance.now();
    const transmit = net_.mbps > 0 ? (bytes * 8) / (net_.mbps * 1000) : 0;
    freeAt = Math.max(freeAt, now) + transmit;
    const previous = queue.at(-1)?.at ?? 0;
    queue.push({ ...item, at: Math.max(previous, freeAt + net_.rttMs / 2 + extraDelay(now)) });
    schedule();
  };
  from.on("data", (data) => {
    if (link.dead) return;
    totals[direction] += data.length;
    push({ data }, data.length);
  });
  from.on("end", () => {
    if (!ended && !link.dead) push({ end: true }, 0);
    ended = true;
  });
}

const server = net.createServer({ allowHalfOpen: true, noDelay: true }, (client) => {
  client.on("error", () => {});
  if (!net_.accept) {
    totals.refused += 1;
    client.resetAndDestroy();
    return;
  }
  totals.accepted += 1;
  const upstream = net.connect({
    port: upstreamPort,
    host: "127.0.0.1",
    noDelay: true,
    allowHalfOpen: true,
  });
  const link = { dead: false, client, upstream };
  links.add(link);
  const readyAt = performance.now() + net_.rttMs * net_.setupRtts;
  pipe(client, upstream, link, "up", (now) => Math.max(0, readyAt - now));
  pipe(upstream, client, link, "down", () => 0);
  const close = () => {
    if (link.dead) return;
    links.delete(link);
    setTimeout(() => {
      client.destroy();
      upstream.destroy();
    }, net_.rttMs / 2);
  };
  client.on("close", close);
  upstream.on("close", close);
  upstream.on("error", close);
});

const control = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://proxy.invalid");
  if (url.pathname === "/set") {
    for (const [key, value] of url.searchParams)
      net_[key] = key === "accept" ? value === "true" : Number(value);
  }
  // Existing flows stop carrying bytes without a FIN or RST, as when a phone changes network.
  if (url.pathname === "/blackhole") {
    for (const link of links) link.dead = true;
  }
  if (url.pathname === "/reset") {
    for (const link of links) {
      link.dead = true;
      link.client.resetAndDestroy();
      link.upstream.destroy();
    }
    links.clear();
  }
  // The host eventually notices a vanished phone; release what a blackhole left behind.
  if (url.pathname === "/reap") {
    for (const link of links)
      if (link.dead) {
        link.client.destroy();
        link.upstream.destroy();
        links.delete(link);
      }
  }
  response.end(JSON.stringify({ ...totals, links: links.size, now: performance.now() }));
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
await new Promise((resolve) => control.listen(0, "127.0.0.1", resolve));
console.log(JSON.stringify({ port: server.address().port, control: control.address().port }));
process.on("SIGTERM", () => process.exit(0));
