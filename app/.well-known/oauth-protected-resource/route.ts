// RFC 9728 protected-resource metadata. The 401 from /mcp points clients here (WWW-Authenticate:
// resource_metadata=...). Twiggy uses plain bearer tokens (made on /connect or by /api/eval/token), so no
// OAuth authorization server is listed; clients send the token in the Authorization header.
import { metadataCorsOptionsRequestHandler, protectedResourceHandler } from "mcp-handler";

export const runtime = "nodejs";

const handler = (req: Request) => {
  const origin = new URL(req.url).origin;
  return protectedResourceHandler({ authServerUrls: [], resourceUrl: `${origin}/mcp` })(req);
};
const OPTIONS = metadataCorsOptionsRequestHandler();

export { handler as GET, OPTIONS };
