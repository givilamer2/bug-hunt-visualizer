// Read-only T3 Code WebSocket RPC client.
//
// The visualiser only needs orchestration reads. It asks the running T3 server
// for short-lived websocket tickets, opens the orchestration protocol socket,
// fetches each hunter's bounded thread projection, and closes the socket.
// Each projection uses its own socket so the T3 server can answer the four
// hunters concurrently instead of serialising them on one connection.

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function extractString(data) {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return String(data);
}

export class T3Client {
  constructor({
    baseUrl,
    token,
    timeoutMs = 15000,
    WebSocketImpl = globalThis.WebSocket,
    fetchImpl = globalThis.fetch,
  }) {
    this.baseUrl = String(baseUrl || "").replace(/\/+$/, "");
    this.token = token || "";
    this.timeoutMs = timeoutMs;
    this.WebSocketImpl = WebSocketImpl;
    this.fetchImpl = fetchImpl;
  }

  isConfigured() {
    return Boolean(this.baseUrl && this.token && this.WebSocketImpl && this.fetchImpl);
  }

  async ticket() {
    if (!this.isConfigured()) throw new Error("T3 client is not configured (missing URL or token)");
    const response = await withTimeout(
      this.fetchImpl(`${this.baseUrl}/api/auth/websocket-ticket`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.token}`,
          "Content-Type": "application/json",
        },
        body: "{}",
      }),
      this.timeoutMs,
      "T3 ticket request",
    );
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).slice(0, 160);
      throw new Error(`T3 ticket request failed (${response.status})${detail ? `: ${detail}` : ""}`);
    }
    const payload = await response.json();
    if (!payload || typeof payload.ticket !== "string" || !payload.ticket) {
      throw new Error("T3 ticket response did not include a ticket");
    }
    return payload.ticket;
  }

  async rpcCall(tag, payload = {}) {
    const ticket = await this.ticket();
    const wsUrl =
      `${this.baseUrl.replace(/^http/i, "ws")}/ws?orchestrationProtocol=2&wsTicket=` +
      encodeURIComponent(ticket);
    const ws = new this.WebSocketImpl(wsUrl);
    const requestId = `hunt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;

    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          // The socket may already be closed.
        }
        fn(value);
      };
      const timer = setTimeout(() => {
        finish(reject, new Error(`T3 RPC ${tag} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);

      ws.addEventListener("open", () => {
        try {
          ws.send(JSON.stringify({ _tag: "Request", id: requestId, tag, payload, headers: [] }));
        } catch {
          finish(reject, new Error(`T3 RPC ${tag} could not be sent`));
        }
      });
      ws.addEventListener("message", (event) => {
        let message;
        try {
          message = JSON.parse(extractString(event.data));
        } catch {
          return;
        }
        if (!message || message._tag === "Pong" || message._tag === "Ack") return;
        if (message._tag !== "Exit" || message.requestId !== requestId) return;
        const exit = message.exit || {};
        if (exit._tag === "Success") {
          finish(resolve, exit.value);
        } else {
          const detail = exit.cause?.message || exit.message || exit._tag || "RPC failed";
          finish(reject, new Error(`T3 RPC ${tag} failed: ${String(detail).slice(0, 180)}`));
        }
      });
      ws.addEventListener("error", () => {
        finish(reject, new Error(`T3 websocket error during ${tag}`));
      });
      ws.addEventListener("close", (event) => {
        if (!settled) finish(reject, new Error(`T3 websocket closed early (${event?.code ?? "?"})`));
      });
    });
  }

  async getThreadProjections(threadIds) {
    if (!this.isConfigured()) throw new Error("T3 client is not configured (missing URL or token)");
    const results = await Promise.allSettled(
      threadIds.map((threadId) =>
        this.rpcCall("orchestration.getThreadProjection", { threadId }),
      ),
    );
    const projections = new Map();
    const errors = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        projections.set(threadIds[index], result.value);
      } else {
        errors.push(result.reason);
      }
    });
    if (projections.size === 0 && errors.length) throw errors[0];
    if (errors.length) {
      console.error(
        `[hunt] T3: ${errors.length}/${threadIds.length} projections failed: ${String(errors[0]?.message || errors[0]).slice(0, 160)}`,
      );
    }
    return projections;
  }
}
