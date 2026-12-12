// Ghostfolio workload for trace-exact.ts. Drives pure functions in
// libs/common, which need neither a NestJS container nor a database, and
// which call OTHER functions in the same library — the calculation helpers
// alone only reach big.js, date-fns and lodash-es, which are not rewritten,
// so they produce no corpus-internal edges to lay against static facts.
//
// Deterministic by construction: no input here reads the clock, the locale or
// the environment, and every argument is a literal.
import { Big } from "big.js";

import { getAnnualizedPerformancePercent, getIntervalFromDateRange } from "./calculation-helper";
import {
  capitalize,
  extractNumberFromString,
  getAllActivityTypes,
  getAssetProfileIdentifier,
  getCountryCodeFromCurrency,
  getCountryName,
  getCurrencyFromSymbol,
  getDateFormatString,
  getDateWithTimeFormatString,
  getEmojiFlag,
  getNumberFormatDecimal,
  getNumberFormatGroup,
  getStartOfUtcDate,
  isCurrency,
} from "./helper";

export async function workload(iters: number) {
  for (let i = 0; i < iters; i++) {
    capitalize("ghostfolio");
    capitalize("");
    extractNumberFromString({ locale: "en-US", value: "1,234.56" });
    extractNumberFromString({ locale: "de-DE", value: "1.234,56" });
    getAllActivityTypes();
    getAssetProfileIdentifier({ dataSource: "YAHOO" as any, symbol: "AAPL" });
    getCurrencyFromSymbol("AAPL.USD");
    getCountryCodeFromCurrency("USD");
    getCountryCodeFromCurrency("CHF");
    getCountryName({ code: "US" });
    getCountryName({ code: "CH" });
    getDateFormatString("en-US");
    getDateWithTimeFormatString("de-DE");
    getEmojiFlag("US");
    getNumberFormatDecimal("en-US");
    getNumberFormatGroup("de-DE");
    getStartOfUtcDate(new Date("2026-03-04T15:45:30Z"));
    isCurrency("USD");
    isCurrency("NOTACURRENCY");

    getIntervalFromDateRange({ dateRange: "1y" });
    getIntervalFromDateRange({ dateRange: "2024" });
    getAnnualizedPerformancePercent({ daysInMarket: 365, netPerformancePercentage: new Big("0.12") });
    getAnnualizedPerformancePercent({ daysInMarket: 0, netPerformancePercentage: new Big("0.5") });
  }
}
