/// <reference types="@cloudflare/vitest-plugin/types" />
import type { D1Migration } from "@cloudflare/vitest-plugin";

declare global {
  interface Env {
    GEMINI_API_KEY?: string;
  }
  namespace Cloudflare {
    interface Env {
      GEMINI_API_KEY?: string;
      TEST_MIGRATIONS?: D1Migration[];
    }
  }
}

declare module "cloudflare:workers" {
  interface ProvidedEnv extends Env {}
}
