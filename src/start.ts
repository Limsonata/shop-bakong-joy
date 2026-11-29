import { createStart, createMiddleware, createCsrfMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

const errorMiddleware = createMiddleware().server(async ({ next, request }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    const { reportServerError } = await import("./lib/server/monitoring");
    await reportServerError(error, { area: "ssr", extra: { path: new URL(request.url).pathname } });
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

/** Report unexpected errors from server functions (orders, admin actions…), then rethrow. */
const serverFnErrorReporting = createMiddleware({ type: "function" }).server(
  async ({ next, serverFnMeta }) => {
    try {
      return await next();
    } catch (error) {
      const { reportServerError } = await import("./lib/server/monitoring");
      await reportServerError(error, {
        area: "serverFn",
        extra: { serverFn: serverFnMeta?.name, file: serverFnMeta?.filename },
      });
      throw error;
    }
  },
);

export const startInstance = createStart(() => ({
  requestMiddleware: [csrfMiddleware, errorMiddleware],
  functionMiddleware: [serverFnErrorReporting],
}));
