/* ---------------- top bar content (item 43), pure: no DOM ----------------
   The strings the top bar shows beside the symbol and in the quote block; quote.js writes them.
   Tested in tests/topbar.test.js. */
import { fmtPrice, fmtChg, pricePrec } from "./format.js";
import { fredKind } from "./fred-model.js";             // item 25

/** Yahoo's instrumentType -> the short type badge on the symbol button. */
const TYPE_BADGE = { EQUITY: "Stock", ETF: "ETF", MUTUALFUND: "Fund", INDEX: "Index", CRYPTOCURRENCY: "Crypto",
                     FUTURE: "Futures", CURRENCY: "FX", OPTION: "Option", MONEYMARKET: "Fund" };
/** Exchange names that say nothing a type badge does not (Yahoo's "CCC" for crypto, "CCY" for FX). */
const EXCH_HIDDEN = new Set(["CCC", "CCY"]);
const EXCH_SHORT = { SNP: "S&P" };

/** The exchange and type badges of the symbol button for the meta of `symbol` (an empty pair while
    the meta on screen belongs to another symbol, e.g. mid-load). `title`: the full wording for the
    button's tooltip. */
export function symbolBadges(meta, symbol){
  const m = meta || {};
  if(!m.symbol || (symbol && String(m.symbol).toUpperCase() !== String(symbol).toUpperCase()))
    return { exch: "", type: "", title: "" };
  // item 25: the symbol itself says FRED; "Macro" in the exchange's place (which a narrow bar leaves out)
  if(m.fred) return { exch: "Macro", type: "", title: [m.fred.title, fredKind(m.fred), "FRED, Federal Reserve Bank of St. Louis"].filter(Boolean).join(" · ") };
  const raw = String(m.fullExchangeName || m.exchangeName || "").trim();
  const exch = EXCH_HIDDEN.has(raw) ? "" : (EXCH_SHORT[raw] || raw);
  const type = TYPE_BADGE[String(m.instrumentType || "").toUpperCase()] || "";
  const name = m.longName || m.shortName || "";
  return { exch, type, title: [name, raw, type].filter(Boolean).join(" · ") };
}

/** The session badge: quote.js marketStatus's {label, cls} as the short word the badge shows
    (Open / Pre / After / Closed) with the full label kept for its tooltip. */
const SHORT = { "Market open": "Open", "Pre-market": "Pre", "After hours": "After", "Market closed": "Closed", "Open 24/7": "Open" };
export function sessionBadge(st){
  const label = st && st.label || "";
  return { text: st?.short ?? SHORT[label] ?? label, cls: st && st.cls || "closed", title: label === "Open 24/7" ? "Open 24/7 (crypto)" : label };
}

/** The extended-hours line under the price (item 12 fills it from the quote feed: marketState PRE
    or POST/POSTPOST with preMarket* / postMarket* fields). `info`: {session: "pre" | "post",
    price, change, changePct, time (epoch s)} or null; `timeText(ts)` formats the time in the
    display zone. Item 12: `info.hint` (optional) is the quote's priceHint. Returns null (line
    hidden) or {label, short, price, chg, time, cls}; `short` is the label in the phone's narrower
    quote block (item 12 fix round 1): the session badge's word ("Pre", "After"). */
export function extLine(info, timeText = () => ""){
  if(!info || !Number.isFinite(info.price) || (info.session !== "pre" && info.session !== "post")) return null;
  const prec = pricePrec(info.price, info.hint);      // item 12: the quote's priceHint, as the price above it
  const chg = Number.isFinite(info.change) ? fmtChg(info.change, info.changePct, prec) : "";
  const label = info.session === "pre" ? "Pre-market" : "After hours";
  return { label, short: SHORT[label], price: fmtPrice(info.price, prec), chg,
           time: Number.isFinite(info.time) ? timeText(info.time) : "",
           cls: !Number.isFinite(info.change) ? "" : info.change >= 0 ? "up" : "down" };
}
