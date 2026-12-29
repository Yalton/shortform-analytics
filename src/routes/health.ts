import type { FastifyInstance } from "fastify";

export type HealthDependencies = {
  databaseReady: () => Promise<boolean>;
};

export function registerHealthRoutes(app: FastifyInstance, dependencies: HealthDependencies): void {
  app.get("/health", async () => ({ status: "ok" }));

  app.get("/ready", async (_request, reply) => {
    const ready = await dependencies.databaseReady();
    if (!ready) {
      return reply.code(503).send({ status: "not_ready" });
    }
    return { status: "ready" };
  });
}
