import { processMarketplaceEnquiry } from "./_forms.js";

interface Res {
  status(code: number): Res;
  json(data: unknown): void;
}

export default async function handler(req: { method?: string; body?: unknown }, res: Res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const result = await processMarketplaceEnquiry(req.body, process.env);
  return res.status(result.status).json(result.body);
}
