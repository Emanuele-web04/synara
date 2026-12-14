// Shared by the viewer and the API. Only server-generated, publication-scoped
// keys can reach the private bucket. Never reuse a generation after retirement.
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const objectPattern = new RegExp(`^v1/(${uuid})/${uuid}/[0-9a-f]{64}$`);

export function isArtifactObjectKey(key: unknown, id?: string): key is string {
  if (typeof key !== "string") return false;
  const match = objectPattern.exec(key);
  return !!match && (id === undefined || match[1] === id);
}

async function digest(html: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(html));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function artifactObjectKey(id: string, html: string) {
  return `v1/${id}/${crypto.randomUUID()}/${await digest(html)}`;
}

export async function verifyArtifactHtml(key: string, html: string) {
  return key.endsWith(`/${await digest(html)}`);
}
