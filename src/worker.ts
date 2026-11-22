import { handleRequest } from "./http.js";
export default {
  async fetch(req: Request, env: Record<string, string | undefined>): Promise<Response> {
    return handleRequest(req, env);
  },
};
