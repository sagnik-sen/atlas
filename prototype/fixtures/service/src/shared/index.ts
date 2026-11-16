// A barrel written as import-then-export: no `export ... from` anywhere.
import type { Thing } from "./thing";
import { mark } from "./thing";

export { Thing, mark };
