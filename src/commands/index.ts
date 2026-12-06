import type { CommandModule } from "../types";
import { idModule } from "./id";
import { newsModule } from "./news";
import { createStartModule } from "./start";

export const COMMAND_MODULES: readonly CommandModule[] = [
  createStartModule(() => COMMAND_MODULES),
  idModule,
  newsModule,
];
