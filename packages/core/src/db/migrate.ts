import { config } from "dotenv";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { ensureFirstProject } from "../projects.js";
import * as schema from "./schema.js";

config({ path: join(dirname(fileURLToPath(import.meta.url)), "../../../../.env.local") });

const url = process.env.DATABASE_URL ?? "postgres://hephaestus:hephaestus@127.0.0.1:5440/hephaestus";
const sql = postgres(url, { max: 1 });
await migrate(drizzle(sql), {
  migrationsFolder: join(dirname(fileURLToPath(import.meta.url)), "../../drizzle"),
});
// The first project is made from the installation's settings, so an installation from before projects carries on unchanged.
const repos = (process.env.HEPH_REPOS ?? "").split(",").map((r) => r.trim()).filter(Boolean);
const made = await ensureFirstProject(drizzle(sql, { schema }), repos);
if (made) console.log(`Made the project "${made.name}" and put every existing request in it.`);
await sql.end();
console.log("Migrations applied.");
