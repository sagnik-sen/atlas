// Constructs the second corpus exposed and Zod has none of (report.md,
// 2026-11-16). The four packages are not installed, on purpose.
import { Injectable, mixin } from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import Big from "big.js";
import * as cheerio from "cheerio";

import { Thing, mark } from "./shared"; // a directory, resolved to its index.ts

export function Guard(strategy: string) {
  class GuardMixin extends AuthGuard(strategy) {} // heritage clause that is a call
  return mixin(GuardMixin); // named import, module not on disk
}

@Injectable()
export class Service {
  total = new Big(1); // default import, module not on disk

  @mark // decorator applied without a call
  load(html: string, thing: Thing) {
    return cheerio.load(html); // namespace import, module not on disk
  }
}
