import "dotenv/config";
import { defineConfig, env } from "prisma/config";

// Prisma ORM 7 moved connection config out of schema.prisma and into this
// file. Migrations for driver-adapter setups (@prisma/adapter-pg here)
// work automatically as of v7 — no `adapter` callback needed here, only
// the plain connection string.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: env("DATABASE_URL"),
  },
});
