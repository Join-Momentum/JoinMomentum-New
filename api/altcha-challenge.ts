import { createAltchaChallenge } from "./_forms.js";

interface Res {
  status(code: number): Res;
  json(data: unknown): void;
  setHeader(name: string, value: string): void;
}

export default async function handler(req: { method?: string }, res: Res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const result = await createAltchaChallenge(process.env);
  // Every visitor must get a fresh challenge.
  res.setHeader("Cache-Control", "no-store");
  return res.status(result.status).json(result.body);
}
