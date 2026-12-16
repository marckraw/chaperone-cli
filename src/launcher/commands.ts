import { EXIT } from "../utils/args.ts";
import { logLine } from "./context.ts";

const RETIRED = {
  pin: "Set the project's version with npm i -D chaperone-cli@<version>.",
  default: "Install your preferred global version with npm i -g chaperone-cli@<version>.",
  cache: "Chaperone no longer caches versions. You can delete the old binaries' cache in ~/.cache/chaperone.",
};

export function retiredCommand(command: keyof typeof RETIRED): number {
  logLine(`"chaperone ${command}" has been retired. ${RETIRED[command]}`);
  return EXIT.ERROR;
}
