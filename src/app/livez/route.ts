import { defineUnscopedRouteHandler } from "@/core/request-scope";

export const GET = defineUnscopedRouteHandler(async () => new Response("ok", { status: 200 }));
