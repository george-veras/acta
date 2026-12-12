import { request } from "node:http";

// A raw HTTP helper for the answer endpoint's tests: node:http, not
// fetch, so the Origin and Referer headers go out exactly as set.
export interface Sent {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: Record<string, unknown> | null;
}

export function send(
  base: string,
  method: string,
  path: string,
  body?: string,
  headers: Record<string, string> = {},
): Promise<Sent> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: Record<string, unknown> | null = null;
        try {
          json = JSON.parse(text) as Record<string, unknown>;
        } catch {
          json = null;
        }
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

export function answerPost(base: string, payload: unknown, headers: Record<string, string> = {}): Promise<Sent> {
  return send(base, "POST", "/agora/answer", typeof payload === "string" ? payload : JSON.stringify(payload), {
    "content-type": "application/json",
    origin: base,
    ...headers,
  });
}
