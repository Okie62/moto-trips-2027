import { betterAuth } from "better-auth";
import { bearer } from "better-auth/plugins";
import { D1Dialect } from "kysely-d1";

const ORIGINS = [
  "https://moto-trips-2027.onrender.com",
  "https://five-moto-trips.apps.grok.bot",
  "https://moto-trips-2027.apps.grok.bot",
  "https://the-bucket-list.apps.grok.bot",
];

export function createAuth(env) {
  if (!env.BETTER_AUTH_SECRET) throw new Error("BETTER_AUTH_SECRET is not set");
  return betterAuth({
    appName: "Moto Trips 2027",
    baseURL: env.BETTER_AUTH_URL || "https://moto-trips-votes.jay-d31.workers.dev",
    basePath: "/api/auth",
    secret: env.BETTER_AUTH_SECRET,
    database: {
      dialect: new D1Dialect({ database: env.DB }),
      type: "sqlite",
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
    },
    plugins: [bearer()],
    trustedOrigins: ORIGINS,
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 100,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
      },
    },
    telemetry: { enabled: false },
    user: {
      additionalFields: {
        role: {
          type: "string",
          required: true,
          defaultValue: "rider",
          input: false,
        },
        disabled: {
          type: "boolean",
          required: true,
          defaultValue: false,
          input: false,
        },
      },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const row = await env.DB.prepare("SELECT disabled FROM user WHERE id = ?").bind(session.userId).first();
            if (row && Number(row.disabled) === 1) return false;
            return { data: session };
          },
        },
      },
    },
  });
}

export { ORIGINS };
